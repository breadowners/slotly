/**
 * Finished G-code of the public site: kept in the visitor's browser only (IndexedDB, compressed), newest 16, so results
 * survive a reload. Where that is not possible (private windows, full disk) they last until the page is closed.
 */
const KEEP = 16, memory = new Map<string, Blob>();
let opened: Promise<IDBDatabase | null> | undefined;
const db = () => opened ??= new Promise(resolve => {
 try {
  const r = indexedDB.open('slotly-gcode', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('files', { keyPath: 'id' }).createIndex('created', 'created'); };
  r.onsuccess = () => resolve(r.result); r.onerror = r.onblocked = () => resolve(null);
 } catch { resolve(null); }
});
const done = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const piped = (blob: Blob, through: CompressionStream | DecompressionStream) => new Response(blob.stream().pipeThrough(through as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>)).blob();

export async function keepGcode(id: string, blob: Blob): Promise<void> {
 memory.set(id, blob);
 // The newest few stay unpacked for the preview and the download; the rest is read back when needed.
 const d = await db(); if (!d || typeof CompressionStream === 'undefined') return;
 try {
  const packed = await piped(blob, new CompressionStream('gzip'));
  await done(d.transaction('files', 'readwrite').objectStore('files').put({ id, created: Date.now(), packed }));
  while (memory.size > 3) memory.delete(memory.keys().next().value!);
  const old = await done(d.transaction('files').objectStore('files').index('created').getAllKeys());
  const files = d.transaction('files', 'readwrite').objectStore('files'); old.slice(0, Math.max(0, old.length - KEEP)).forEach(k => files.delete(k));
 } catch { /* stays in memory */ }
}
export async function gcodeBlob(id: string): Promise<Blob | null> {
 const hit = memory.get(id); if (hit) return hit;
 const d = await db(); if (!d) return null;
 try {
  const row = await done(d.transaction('files').objectStore('files').get(id) as IDBRequest<{ packed: Blob } | undefined>);
  return row ? await piped(row.packed, new DecompressionStream('gzip')) : null;
 } catch { return null; }
}
export async function hasGcode(id: string): Promise<boolean> {
 if (memory.has(id)) return true;
 const d = await db(); if (!d) return false;
 try { return !!await done(d.transaction('files').objectStore('files').getKey(id)); } catch { return false; }
}
