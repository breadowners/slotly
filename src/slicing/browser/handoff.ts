/**
 * Public site only: opens a plate in PrusaSlicer or EasyPrint. Neither takes a file straight from a web page, so the plate
 * goes through Prusa's import service, which keeps it for a short time and answers with a link for each of the two.
 * https://slicer.printables.com/developers/import
 */
export const IMPORT_URL = 'https://slicer.printables.com/import';
export type SlicerApp = 'prusaslicer' | 'easyprint';
export const SLICER_NAMES: Record<SlicerApp, string> = { prusaslicer: 'PrusaSlicer', easyprint: 'EasyPrint' };
/** The only links that are opened, whatever the service answers. */
const LINKS: Record<SlicerApp, { key: string; ok: RegExp }> = {
 prusaslicer: { key: 'prusaslicer_url', ok: /^prusaslicer:\/\/open\/?\?file=https(%3A%2F%2F|:\/\/)slicer\.printables\.com(%2F|\/)/i },
 easyprint: { key: 'easyprint_url', ok: /^https:\/\/(www|slicer)\.printables\.com\// },
};
/** PrusaSlicer is a desktop app. An iPad that asks for desktop pages calls itself a Macintosh, but has a touch screen. */
export const hasPrusaSlicer = (nav: { userAgent: string; maxTouchPoints?: number }) =>
 !/Android|iPhone|iPad|iPod/i.test(nav.userAgent) && !(/Macintosh/.test(nav.userAgent) && (nav.maxTouchPoints ?? 0) > 1);

/** Sends one plate and returns the link that opens it. Nothing about the visitor or their design's name goes along. */
export async function handOff(plate3mf: Uint8Array, filename: string, app: SlicerApp, signal?: AbortSignal, send: typeof fetch = fetch): Promise<string> {
 const body = new FormData();
 body.append('file', new File([new Uint8Array(plate3mf)], filename, { type: 'model/3mf' }));
 body.append('file_source_name', 'Slotly'); body.append('file_source_url', 'https://slotly-app.pages.dev');
 let res: Response;
 try { res = await send(IMPORT_URL, { method: 'POST', headers: { Accept: 'application/json' }, body, credentials: 'omit', signal }); }
 catch { throw new Error('Could not reach Prusa’s server. Try again, or download the 3MF.'); }
 if (!res.ok) throw new Error(res.status === 413 ? 'This plate is too large to send. Download the 3MF instead.' : 'Prusa’s server did not take the plate. Try again, or download the 3MF.');
 const { key, ok } = LINKS[app], link = (await res.json().catch(() => null) as Record<string, unknown> | null)?.[key];
 if (typeof link !== 'string' || !ok.test(link)) throw new Error('Prusa’s server gave no usable link. Download the 3MF instead.');
 return link;
}
