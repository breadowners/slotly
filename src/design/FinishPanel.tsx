/** Design → Geometry → FINISH: edge-treatment presets and fields, with detail B (wall profile) and view C (corner plan). */
import React, { useRef, useState } from 'react';
import { DimField, fmt } from '../ui';
import { useAppState } from '../appState';
import { CornerView, FinishDetail } from '../drawings';
import { DEFAULT_FINISH, FINISH_EPS, FINISH_PRESETS, clampFinish, finishLimits, finishName, finishNotes, fittedPreset, floorMax, footJointMax, resolveFinish, rimMax, type Finish, type FinishPreset, type Rim } from '../finish';
import type { Settings, Tile } from '../geometry';
import type { Connection } from '../connections';

const PRESETS = Object.keys(FINISH_PRESETS) as FinishPreset[];
const RIMS: [Rim, string][] = [['none', 'None'], ['chamfer', 'Chamfer'], ['fillet', 'Fillet']];
const mm2 = (n: number) => Number(n.toFixed(2)).toString();
/** Limits are shown and committed rounded down to 0.01 mm, so a committed value is always within the real limit. */
const floor2 = (n: number) => Number.isFinite(n) ? Math.max(0, Math.floor(n * 100 + 1e-6) / 100) : 0;
/** Slider span of the radius fields: the working range of edge radii (R0.5–R12) gets the whole track, though typing reaches the manufacturing limit. */
const RADIUS_SPAN = 12;

/**
 * Finish field: a value inside the manufacturing limit commits as you type; past it the draft is kept while typing and
 * the limit is committed on blur / Enter (label scrub and slider stop at it), with the reason in the status bar.
 */
function FinishField({ label, value, limit, step = 0.1, span, hint, why, note, onCommit, onLimit, children }: { label: string; value: number; limit: number; step?: number; span?: number; hint: string; why: string; note?: string; onCommit: (n: number) => void; onLimit: (message: string) => void; children?: React.ReactNode }) {
 const [draft, setDraft] = useState<number | null>(null), box = useRef<HTMLDivElement>(null);
 const commit = (n: number) => { const v = Math.min(limit, Math.max(0, n)); onCommit(Number(v.toFixed(2))); if (n > limit + 1e-9) onLimit(`${label}: at most ${mm2(limit)} mm. ${why}`); setDraft(null); };
 const change = (n: number) => {
  if (!Number.isFinite(n)) { setDraft(n); return; }
  if (n >= 0 && n <= limit + 1e-9) { onCommit(n); setDraft(null); }
  else if (box.current?.contains(document.activeElement)) setDraft(n);
  else commit(n);
 };
 const atLimit = limit > 0 && value >= limit - 1e-6;
 return <div ref={box} className="finish-field" onBlur={() => { if (draft !== null && Number.isFinite(draft)) commit(draft); else setDraft(null); }} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLElement).blur?.(); }}>
  <DimField label={label} value={draft ?? value} min={0} max={limit} span={span} step={step} hint={hint} onChange={change} />
  {(atLimit || note || children) && <div className="field-notes">
   {atLimit && <p className="field-note" data-tone="limit"><b>Max {mm2(limit)}</b> {why}</p>}
   {note && <p className="field-note" data-tone="info">{note}</p>}
   {children}
  </div>}
 </div>;
}

export default function FinishPanel({ settings: s, setSettings, tiles, connection, onLimit }: { settings: Settings; setSettings: React.Dispatch<React.SetStateAction<Settings>>; tiles: Tile[]; connection: Connection; onLimit: (message: string) => void }) {
 const { beginGesture, endGesture } = useAppState();
 const f = resolveFinish(s), notes = finishNotes(s), L = finishLimits(s, tiles, connection), rim = f.rim === 'none' ? 0 : f.rimSize;
 // A preset or rim kind is a discrete choice: its own undo step, never merged with a quick next click.
 const choose = (fn: (x: Settings) => Settings) => { beginGesture(); setSettings(fn); endGesture(true); };
 // Presets are fitted to this design: clamped to its walls and heights, the corner kept clear of the joints.
 const name = finishName(s, tiles, connection), preset = name === 'custom' ? undefined : name;
 const set = (patch: Partial<Finish>) => setSettings(x => ({ ...x, finish: { ...resolveFinish(x), ...patch } }));
 const setRim = (kind: Rim) => choose(x => { const cur = resolveFinish(x); return { ...x, finish: clampFinish({ ...cur, rim: kind, rimSize: kind === 'none' || cur.rimSize >= FINISH_EPS ? cur.rimSize : Math.min(DEFAULT_FINISH.rimSize, rimMax(x)) }, x) }; });
 // Why each limit binds (manufacturing reasons only).
 const halfSide = tiles.length ? Math.min(...tiles.map(t => Math.min(t.width, t.length) / 2)) : Infinity;
 const why = {
  corner: L.corner < halfSide - 1e-6 ? 'A larger corner would cut into the joint nearest the corner.' : 'Half the smallest module side: a fully rounded end.',
  pocket: 'A full round across the widest compartment. Smaller compartments get the largest radius that fits.',
  floor: L.floor < L.pocket - 1e-6 ? `It must fit the ${fmt(s.height - s.base)} mm of wall above the floor, below the top edge break.` : 'A full round across the widest compartment. Smaller compartments get the largest radius that fits.',
  rimSize: L.rimSize < rimMax(s) - 1e-6 ? `With the ${mm2(f.floor)} mm floor fillet it must fit the ${fmt(s.height - (s.bottomless ? 0 : s.base))} mm of wall above the floor. Reduce the floor fillet for a larger break.` : `Half the ${mm2(s.wall)} mm wall: a full round. The break is cut on both sides of every wall and divider.`,
  foot: connection.type !== 'none' && L.foot <= footJointMax(connection) + 1e-9 && tiles.some(t => t.edges?.left || t.edges?.front) ? 'One nozzle line of every joint receiver stays on the bed.' : L.foot >= s.height / 3 - 1e-6 ? 'A third of the organizer height.' : s.bottomless ? 'Within half the wall on a bottomless frame so the walls keep enough bed contact.' : 'Within the base plus half the wall: at least half the wall remains just above the floor.',
 };
 const limits = { corner: floor2(L.corner), pocket: floor2(L.pocket), floor: floor2(L.floor), rimSize: floor2(L.rimSize), foot: floor2(L.foot) };
 const full = f.rim === 'fillet' && f.rimSize >= rimMax(s) - 1e-6;
 return <>
  <div className="seg-control finish-presets" role="group" aria-label="Finish preset">
   {PRESETS.map(name => <button key={name} aria-pressed={preset === name} title={name === 'standard' ? 'Default finish' : undefined} onClick={() => choose(x => ({ ...x, finish: fittedPreset(name, x, tiles, connection) }))}>{name}</button>)}
   <button disabled aria-pressed={!preset} title="Values edited from a preset">Custom</button>
  </div>
  <FinishField label="Corner R" value={f.corner} limit={limits.corner} span={RADIUS_SPAN} hint="Outer vertical corner radius of every module" why={why.corner} note={notes.corner} onCommit={n => set({ corner: n })} onLimit={onLimit} />
  <FinishField label="Pocket R" value={f.pocket} limit={limits.pocket} span={RADIUS_SPAN} hint="Inner corner fillet of every compartment; concentric with the outer corner at the module corners" why={why.pocket} note={notes.pocket} onCommit={n => set({ pocket: n })} onLimit={onLimit} />
  {!s.bottomless && <FinishField label="Floor R" value={f.floor} limit={limits.floor} span={RADIUS_SPAN} hint="Fillet where the compartment floor meets the walls: parts slide out, easy to clean" why={why.floor} note={notes.floor} onCommit={n => set({ floor: n })} onLimit={onLimit} />}
  <div className="field"><span className="field-label static" title="Edge break on the top edges of every wall and divider">Rim edge</span><div className="seg-control" role="group" aria-label="Top edge break">{RIMS.map(([kind, name]) => <button key={kind} aria-pressed={f.rim === kind} onClick={() => setRim(kind)}>{name}</button>)}</div></div>
  {f.rim !== 'none' && <FinishField label={f.rim === 'chamfer' ? 'Rim × 45°' : 'Rim R'} value={f.rimSize} limit={limits.rimSize} step={0.05} hint="Size of the top edge break, on both sides of every wall" why={why.rimSize} note={notes.rimSize} onCommit={n => set({ rimSize: n })} onLimit={onLimit}>
   <button className="btn ghost small field-action" aria-pressed={full} disabled={full} onClick={() => choose(x => { const cur = resolveFinish(x), r = rimMax(x); return { ...x, finish: { ...cur, rim: 'fillet', rimSize: r, floor: Math.min(cur.floor, floor2(floorMax(x, r))) } }; })}>Full round</button>
  </FinishField>}
  <FinishField label="Foot × 45°" value={f.foot} limit={limits.foot} hint="45° chamfer on the outer bottom edge" why={why.foot} note={notes.foot} onCommit={n => set({ foot: n })} onLimit={onLimit}>
   <p className="field-note">Bottom edges get a 45° chamfer, never a fillet: a rounded bottom edge would overhang the bed. The chamfer also cancels first-layer elephant's foot.</p>
  </FinishField>
  <FinishDetail settings={s} />
  <CornerView settings={s} />
  <p className="readout-note">Every edge is real geometry in the exported STL and 3MF. Joint tabs and sockets keep sharp mating faces, so the fit is unchanged.{rim > 0 && s.flare ? ' On a flared wall the top break trims the leaning top edge slightly.' : ''}</p>
 </>;
}
