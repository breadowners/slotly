/// <reference lib="webworker" />
/** Reads a finished G-code once off the main thread: where it extrudes, and whether every part is in it. */
import { parseGcodeStats, type Footprint } from '../../../server/profiles';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (e: MessageEvent<{ gcode: Uint8Array<ArrayBuffer>; parts: Footprint[] }>) => {
 const { gcode, parts } = e.data, { stats, extents, hits } = parseGcodeStats(new TextDecoder().decode(gcode), parts, { afterStart: true });
 ctx.postMessage({ gcode, layers: stats.layers, maxZ: stats.maxZ, extents, hits }, [gcode.buffer]);
};
