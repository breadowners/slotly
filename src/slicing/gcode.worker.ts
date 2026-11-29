/// <reference lib="webworker" />
/** Fetches and parses a sliced plate's G-code off the main thread; typed arrays are transferred back, not copied. */
import { parseGcode, transferables } from './gcode';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = async (e: MessageEvent<{ id: number; url: string }>) => {
 const { id, url } = e.data;
 try {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw Object.assign(new Error(res.status === 404 ? 'This slice is no longer on the bridge. Slice the plate again.' : `Could not load G-code (${res.status}).`), { status: res.status });
  const model = parseGcode(await res.text());
  ctx.postMessage({ id, model }, transferables(model));
 } catch (err) {
  ctx.postMessage({ id, error: (err as Error).message || 'Could not read the G-code.', status: (err as { status?: number }).status ?? 0 });
 }
};
