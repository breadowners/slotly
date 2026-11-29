/** Top-bar hint for the Slicing tab: "4/6 sliced", busy while slicing, warn when results are stale. Owned by the Slicing workspace. */
import { useEffect, useSyncExternalStore } from 'react';
import { useAppState } from '../appState';
import { engineStore, slicerStatus, type EngineState } from './api';
import { slicingSummary, useJobs, type SlicingSummary } from '../jobs';
import type { TabHint } from '../shell';

export function slicingHint(sum: SlicingSummary, engine: EngineState = { state: 'unknown' }): TabHint {
 if (engine.state === 'unavailable' && !sum.active) return { text: 'Unavailable', tone: 'error', title: engine.reason };
 if (!sum.total) return null;
 const text = `${sum.done}/${sum.total} sliced`;
 if (sum.active) return { text, tone: 'busy', title: `Slicing ${sum.active} plate${sum.active === 1 ? '' : 's'}` };
 if (sum.errors) return { text, tone: 'error', title: `${sum.errors} plate${sum.errors === 1 ? '' : 's'} failed to slice` };
 if (sum.stale) return { text, tone: 'warn', title: `${sum.stale} result${sum.stale === 1 ? ' is' : 's are'} out of date after design or settings changes` };
 return { text, tone: sum.done === sum.total ? 'ok' : 'idle' };
}
export function useSlicingHint(): TabHint {
 const { plateHashes } = useAppState(), jobs = useJobs(), engine = useSyncExternalStore(engineStore.subscribe, engineStore.getState, engineStore.getState);
 // Check the engine once at startup so other workspaces can show "Unavailable" before Slicing is opened.
 useEffect(() => { if (engineStore.getState().state === 'unknown') slicerStatus().catch(() => undefined); }, []);
 return slicingHint(slicingSummary(jobs, plateHashes), engine);
}
