/**
 * Which Slotly this is. The public site (vite build --mode public) runs entirely in the visitor's browser: Design and Slice,
 * with OrcaSlicer's engine in a worker. The private one also has the server's PrusaSlicer, the printer and the library.
 * The build replaces the constant, so each keeps only its own code.
 */
declare const __SLOTLY_PUBLIC__: boolean | undefined;
export const PUBLIC: boolean = typeof __SLOTLY_PUBLIC__ !== 'undefined' && __SLOTLY_PUBLIC__;
