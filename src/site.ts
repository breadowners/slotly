/**
 * Which Slotly this is. The public site (vite build --mode public) runs entirely in the visitor's browser: Design and Slice,
 * with OrcaSlicer's engine in a worker. The private one also has the server's PrusaSlicer, the printer and the library.
 * The build replaces the constant, so each keeps only its own code.
 */
declare const __SLOTLY_PUBLIC__: boolean | undefined;
export const PUBLIC: boolean = typeof __SLOTLY_PUBLIC__ !== 'undefined' && __SLOTLY_PUBLIC__;

/** Where "Buy me a coffee" leads. Without an address the link is not shown anywhere. */
export const SUPPORT_URL: string = 'https://ko-fi.com/mengxihe';

/**
 * What the About page shows, written into the build (release() in vite.config.ts). The star count is as old as the build:
 * Slotly itself loads nothing from other sites, so a visitor's browser never asks GitHub for it.
 */
export type Release = { commit: string; date: string; stars: number };
declare const __SLOTLY_RELEASE__: Release | undefined;
export const RELEASE: Release = typeof __SLOTLY_RELEASE__ !== 'undefined' ? __SLOTLY_RELEASE__ : { commit: '', date: '', stars: 0 };
