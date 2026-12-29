/**
 * Retakes every picture of the interface in docs/screenshots, so they match the current look:
 *
 *   npm i --no-save playwright       (once; uses Playwright's browser, or else Chrome)
 *   npm run screenshots              all pictures
 *   npm run screenshots -- slice     only those whose name contains "slice"
 *
 * It builds Slotly into a temporary folder and uses a simulated printer, an empty library and an empty slicer cache there:
 * nothing of the real ones is read or changed. The two pictures with toolpaths need PrusaSlicer on this computer.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COLORS } from '../src/appState';
import { buildLevels, defaults, type Layout, type Settings } from '../src/geometry';
import { defaultConnection, type Connection } from '../src/connections';
import { defaultOpenJoint, defaultRodConfig, seamKey } from '../src/levels';
import { PRINTERS } from '../src/printers';
import { parseProject, serializeProject, type Project } from '../src/project';
import { HAND_GAP } from '../src/stack';
import { startMockMoonraker } from './mock-moonraker.mjs';
// @ts-ignore: only needed here, so it is not a dependency of Slotly
const { chromium } = await import('playwright');

const OUT = 'docs/screenshots', APP = 4197, MOCK = 7129, only = process.argv[2] ?? '', tmp = mkdtempSync(join(tmpdir(), 'slotly-shots-'));
const color = (name: string) => COLORS.find(c => c.name === name)!.hex, dovetail: Connection = { ...defaultConnection, type: 'dovetail' };
const cell = (columns: number, rows: number, more: Partial<Layout> = {}): Layout => ({ columns, rows, ...more });
const design = (settings: Partial<Settings>, rest: Partial<Project>): Project => {
 const p = serializeProject({ settings: { ...defaults, maxTile: 210, ...settings }, layouts: {}, connection: dovetail, printer: PRINTERS.find(x => x.id === 'ender3pro')!, openJoint: defaultOpenJoint, ...rest });
 return parseProject(JSON.parse(JSON.stringify(p)));
};
export const DESIGNS: Record<string, Project> = {
 'Bedside drawer': design({ width: 430, length: 350, drawerHeight: 100, height: 45, bottomless: true, openSides: true }, { color: color('Sand'), openSeams: [seamKey('y', 0, 2)],
  layouts: { '0-0': cell(2, 2), '0-1': cell(2, 1), '0-2': cell(1, 1), '1-0': cell(1, 1), '1-1': cell(1, 2), '1-2': cell(1, 1) } }),
 'Bedside frame': design({ width: 430, length: 350, drawerHeight: 100, height: 48, bottomless: true, openSides: true }, { color: color('Slate'), openSeams: [seamKey('y', 0, 2)],
  layouts: Object.fromEntries(['0-0', '0-1', '0-2', '1-0', '1-1', '1-2'].map(k => [k, cell(1, 1)])) }),
 'Kitchen drawer': design({ width: 460, length: 380, drawerHeight: 170, height: 45, bottomless: true, openSides: true }, { color: color('Sage'), openSeams: [seamKey('x', 0, 1)], rodConfig: { ...defaultRodConfig, placement: 'all' },
  layouts: { '0-0': cell(1, 3), '0-1': cell(2, 1), '0-2': cell(2, 2), '1-0': cell(1, 1), '1-1': cell(1, 1), '1-2': cell(1, 1) },
  upperLevels: [{ id: 'L2', height: 40, lift: HAND_GAP, openSeams: [], excluded: ['0-0', '0-1', '0-2'], layouts: { '1-0': cell(1, 2), '1-1': cell(1, 1), '1-2': cell(2, 2) } }] }),
};
for (const [name, p] of Object.entries(DESIGNS)) {
 const b = buildLevels(p.settings, p.layouts, p.connection, p.printer, p.openSeams, p.openJoint, p.upperLevels, p.rodConfig, p.excluded);
 if (b.errors.length) throw new Error(`${name}: ${b.errors[0]}`);
 writeFileSync(join(tmp, `${name}.slotly.json`), JSON.stringify(p));
}

execFileSync('npx', ['vite', 'build', '--outDir', join(tmp, 'dist'), '--emptyOutDir', '--logLevel', 'error'], { stdio: 'inherit' });
for (const d of ['library', 'slicer']) mkdirSync(join(tmp, d));
const mock = await startMockMoonraker({ port: MOCK, speed: 30, printSeconds: 900, quiet: true });
const app = spawn('npx', ['vite', 'preview', '--outDir', join(tmp, 'dist'), '--host', 'localhost', '--port', String(APP), '--strictPort'], { stdio: 'ignore', detached: true, env: { ...process.env, SLOTLY_LIBRARY_DIR: join(tmp, 'library'), SLOTLY_SLICER_DIR: join(tmp, 'slicer'), SLOTLY_PRINTER: mock.url } });
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
 const args = ['--use-angle=metal', '--hide-scrollbars'];
 browser = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));
 const url = `http://localhost:${APP}/`;
 for (let i = 0; ; i++) { try { if ((await fetch(url)).ok) break; } catch { /* starting */ } if (i > 60) throw new Error(`Nothing answers on port ${APP}.`); await new Promise(r => setTimeout(r, 250)); }
 const open = async (name: string) => {
  const ctx = await browser!.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await ctx.route(/mainsailos|:7125/, (r: { abort: () => unknown }) => r.abort());
  await ctx.addInitScript((u: string) => { localStorage.setItem('slotly-printer-url', u); localStorage.setItem('slotly-printer-autoconnect', '1'); }, mock.url);
  const page = await ctx.newPage(); page.setDefaultTimeout(30_000);
  await page.goto(url); await page.waitForSelector('.vp-toolbar'); await page.setInputFiles('.topbar input[type=file]', join(tmp, `${name}.slotly.json`)); await page.waitForTimeout(700);
  const quiet = async () => { await page.locator('.toast button').click({ timeout: 800 }).catch(() => undefined); await page.mouse.move(700, 897); await page.waitForTimeout(500); };
  const shot = async (file: string) => { await quiet(); await page.screenshot({ path: join(OUT, `${file}.png`) }); console.log(`${file}.png`); };
  const sliceAll = async () => {
   await page.click('#ws-tab-slicing'); await page.waitForSelector('#slicer-profile'); await page.locator('.slicing-plates .btn.block').first().click();
   await page.waitForFunction(() => { const c = [...document.querySelectorAll('.sl-plate:not(.fit-test-card) .pr-chip')]; return c.length > 0 && c.every(e => ['ok', 'error'].includes((e as HTMLElement).dataset.tone ?? '')); }, null, { timeout: 180_000 });
   await page.waitForTimeout(2500);
  };
  /** Shows the first plate PrusaSlicer has nothing to warn about. */
  const calmPlate = async () => { for (const p of await page.locator('.sl-plate:not(.fit-test-card)').all()) { await p.click({ position: { x: 60, y: 20 } }); await page.waitForTimeout(1500); if (!await page.locator('.stage-issue').count()) return; } };
  return { page, shot, sliceAll, calmPlate, done: () => ctx.close() };
 };
 type Shoot = Awaited<ReturnType<typeof open>>;
 const jobs: [string, string, (s: Shoot) => Promise<void>][] = [
  ['design-drawer-3d', 'Bedside drawer', async () => undefined],
  ['bottomless-frame-3d', 'Bedside frame', async () => undefined],
  ['multilevel-stack-3d', 'Kitchen drawer', async s => { if (await s.page.locator('.strength.weak').count()) throw new Error('The example has trays that would not stay up.'); }],
  ['nested-plates-2d', 'Bedside frame', async s => { await s.sliceAll(); await s.page.locator('.slicing-view').getByRole('button', { name: 'Top view' }).click(); await s.page.waitForTimeout(900); }],
  ['joint-fit-test', 'Kitchen drawer', async s => { await s.page.click('#ws-tab-slicing'); await s.page.waitForSelector('#slicer-profile'); await s.page.getByRole('button', { name: 'What it tests' }).click(); await s.page.waitForTimeout(1500); }],
  ['slice-workspace', 'Bedside drawer', async s => { await s.sliceAll(); await s.calmPlate(); }],
  ['print-workspace', 'Bedside drawer', async s => {
   await s.sliceAll(); await s.page.click('#ws-tab-manufacturing'); await s.page.getByRole('button', { name: 'Upload & print', exact: true }).first().click();
   const ask = s.page.locator('.mfg-confirm'); await ask.getByLabel('Bed is clear and ready').check();
   await ask.getByRole('button', { name: /Upload & print/ }).click();
   for (let i = 0; i < 240; i++) {
    const q = await (await fetch(`${mock.url}/printer/objects/query?display_status`)).json() as { result?: { status?: { display_status?: { progress?: number } } } };
    if ((q.result?.status?.display_status?.progress ?? 0) >= 0.3) break; await s.page.waitForTimeout(250);
   }
  }],
 ];
 for (const [file, name, act] of jobs.filter(j => j[0].includes(only))) { const s = await open(name); try { await act(s); await s.shot(file); } finally { await s.done(); } }
} finally {
 await browser?.close(); try { process.kill(-app.pid!); } catch { /* already gone */ } await mock.close(); rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
