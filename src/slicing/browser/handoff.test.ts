import assert from 'node:assert/strict';
import test from 'node:test';
import { IMPORT_URL, handOff, hasPrusaSlicer } from './handoff';

const bytes = new Uint8Array([80, 75, 3, 4]);
const answer = { file_url: 'https://slicer.printables.com/import/temp/a.3mf', easyprint_url: 'https://www.printables.com/slice?file_url=x', prusaslicer_url: 'prusaslicer://open?file=https%3A%2F%2Fslicer.printables.com%2Fimport%2Ftemp%2Fa.3mf' };
const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

test('a plate is sent to Prusa as a 3MF, without the design name or anything about the visitor', async () => {
 let url = '', init: RequestInit = {};
 const send = (async (u: string, i: RequestInit) => { url = u; init = i; return new Response(JSON.stringify(answer)); }) as unknown as typeof fetch;
 assert.equal(await handOff(bytes, 'slotly-plate-01.3mf', 'prusaslicer', undefined, send), answer.prusaslicer_url);
 assert.equal(url, IMPORT_URL); assert.equal(init.method, 'POST'); assert.equal(init.credentials, 'omit');
 const form = init.body as FormData, file = form.get('file') as File;
 assert.equal(file.name, 'slotly-plate-01.3mf'); assert.equal(file.type, 'model/3mf'); assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);
 assert.deepEqual([...form.keys()], ['file', 'file_source_name', 'file_source_url']);
});
test('each app gets its own link, and only links to Prusa are opened', async () => {
 assert.equal(await handOff(bytes, 'p.3mf', 'easyprint', undefined, reply(answer)), answer.easyprint_url);
 for (const bad of ['https://example.com/slice', 'javascript:alert(1)', 'https://www.printables.com.example.com/', undefined, 5]) await assert.rejects(handOff(bytes, 'p.3mf', 'easyprint', undefined, reply({ easyprint_url: bad })), /Download the 3MF/);
 for (const bad of ['prusaslicer://open?file=https%3A%2F%2Fexample.com%2Fa.3mf', answer.easyprint_url]) await assert.rejects(handOff(bytes, 'p.3mf', 'prusaslicer', undefined, reply({ prusaslicer_url: bad })), /Download the 3MF/);
});
test('a failure says what to do instead', async () => {
 await assert.rejects(handOff(bytes, 'p.3mf', 'easyprint', undefined, reply({ error: 'file-too-large' }, 413)), /too large.*Download the 3MF/);
 await assert.rejects(handOff(bytes, 'p.3mf', 'easyprint', undefined, reply({ error: 'upload-failed' }, 500)), /Try again/);
 await assert.rejects(handOff(bytes, 'p.3mf', 'easyprint', undefined, (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch), /Could not reach/);
 await assert.rejects(handOff(bytes, 'p.3mf', 'easyprint', undefined, (async () => new Response('<html>')) as unknown as typeof fetch), /no usable link/);
});
test('PrusaSlicer is offered on computers only', () => {
 assert.ok(hasPrusaSlicer({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 })); assert.ok(hasPrusaSlicer({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 10 }));
 assert.ok(!hasPrusaSlicer({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 })); assert.ok(!hasPrusaSlicer({ userAgent: 'Mozilla/5.0 (Linux; Android 15)' })); assert.ok(!hasPrusaSlicer({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0)' }));
});
