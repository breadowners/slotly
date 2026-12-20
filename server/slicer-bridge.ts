/**
 * Slotly ↔ PrusaSlicer bridge. A Vite plugin (dev and preview servers) that runs the PrusaSlicer CLI
 * on this machine. Every endpoint lives under /api/slicer/* and only answers loopback callers.
 *
 *  GET  /api/slicer/session         → account namespace for browser storage
 *  GET  /api/slicer/library         → current account’s designs, slices and prints
 *  GET  /api/slicer/status          → SlicerStatus
 *  POST /api/slicer/slice           ← SliceRequest (JSON, 3MF as base64) → SliceResponse
 *  GET  /api/slicer/gcode/:jobId    → G-code text (Content-Disposition filename; ?inline=1 for inline; HEAD to check it still exists)
 *  POST /api/slicer/open            ← OpenRequest → opens the plate in the PrusaSlicer desktop app
 *
 * Results live in a per-user cache folder (see defaultWorkDir) and survive dev-server restarts; the newest
 * `keepJobs` are kept. A client that disconnects (aborted fetch) drops its queued slice or stops PrusaSlicer.
 */
import { createAccess, defaultLibraryDir, guardOrigin, isProxyHostRequest, SESSION_COOKIE, SESSION_MAX_AGE, sessionAuthConfig, signSession, verifyPassword, verifyProxySecret, verifySessionCookie } from './access.ts';
import { openLibrary, snapshot, type Snapshot } from './library.ts';
import { execFile, spawn } from 'node:child_process';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir, platform } from 'node:os';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { Plugin } from 'vite';
import { encodePng, extentProblems, injectThumbnails, plateThumbnail, gcodeFilename, isAdvancedKey, mergePreset, missingParts, modelFootprints, parseBedShape, parseGcodeStats, parseIni, placementErrors, plateOffset, profileDefaults, serializeIni, translateBuildItems, validateAdvanced, validateOverrides, type BedRect, type Ini, type SliceStats } from './profiles.ts';

export type ProfileInfo = {
 id: string; name: string; description?: string; source: 'slotly' | 'custom'; printer?: string; print?: string; filament?: string; bed?: BedRect; maxHeight: number; nozzle?: number; gcodeFlavor?: string;
 /** Values of the quick overrides (OVERRIDES keys). */ defaults: Record<string, string>;
 /** Settings an advanced `key = value` override may change, with the profile's value (single-line values only). */ settings: Record<string, string>;
};
export type FilamentInfo = { id: string; name: string; source: 'prusaslicer'; type?: string; defaults: Record<string, string> };
export type SlicerStatus = { available: boolean; binary: string | null; version: string | null; error?: string; busy: boolean; queued: number; profiles: ProfileInfo[]; filaments: FilamentInfo[]; defaultProfile: string | null; userPresetDir: string | null; /** Sliced results kept on disk. */ jobs: number };
export type SliceRequest = {
 /** Plate 3MF bytes from plate3MF(), base64. */ plate: string;
 plateIndex?: number; profileId?: string;
 /** Omit or null to keep the profile's own filament settings. */ filamentId?: string | null;
 overrides?: Record<string, number | string | boolean>;
 /** Extra `key = value` settings; keys must exist in the base profile; G-code/host/output keys are refused. */ advanced?: [string, string][] | Record<string, string>;
 /** The Slotly bed the plate was laid out on (bedFor(printer)); used to center the plate on the profile bed. */ bed?: { width: number; length: number; height?: number };
 name?: string;
 version?: number; snapshot?: Snapshot;
};
export type SliceResponse = { version?: number; jobId: string; filename: string; stats: SliceStats; warnings: string[]; log: string; offset: { x: number; y: number }; extents?: { minX: number; minY: number; maxX: number; maxY: number; maxZ: number }; profile: { id: string; bed?: BedRect; maxHeight: number }; durationMs: number };
export type OpenRequest = { plate: string; plateIndex?: number; profileId?: string; bed?: { width: number; length: number } };

export type BridgeOptions = {
 libraryDir?: string; profilesDir?: string; userPresetDir?: string | null; binary?: string; keepJobs?: number; timeoutMs?: number;
 /** Where results are kept (default: per-user cache folder, SLOTLY_SLICER_DIR overrides). */ workDir?: string;
 /** Slices allowed to wait in line before the bridge answers 429. */ maxQueue?: number;
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PROFILE = 'ender3pro-klipper-fast-draft';
const MAX_BODY = 96 * 1024 * 1024;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Per-user cache folder for slice results (private to the user, unlike a shared /tmp on Linux). */
function defaultWorkDir(): string {
 const home = homedir();
 if (platform() === 'darwin') return join(home, 'Library/Caches/Slotly/slicer');
 if (platform() === 'win32') return join(process.env.LOCALAPPDATA || join(home, 'AppData/Local'), 'Slotly/slicer');
 return join(process.env.XDG_CACHE_HOME || join(home, '.cache'), 'slotly/slicer');
}

/** Platform default for PrusaSlicer's user preset folder (overridable with PRUSASLICER_DATADIR). */
function defaultPresetDir(): string | null {
 if (process.env.PRUSASLICER_DATADIR) return process.env.PRUSASLICER_DATADIR;
 const home = homedir();
 if (platform() === 'darwin') return join(home, 'Library/Application Support/PrusaSlicer');
 if (platform() === 'win32') return process.env.APPDATA ? join(process.env.APPDATA, 'PrusaSlicer') : null;
 return existsSync(join(home, '.config/PrusaSlicer')) ? join(home, '.config/PrusaSlicer') : join(home, '.PrusaSlicer');
}

const run = (file: string, args: string[], timeout = 15000) => new Promise<{ stdout: string; stderr: string }>((ok, fail) => execFile(file, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => err ? fail(Object.assign(err, { stdout, stderr })) : ok({ stdout: String(stdout), stderr: String(stderr) })));
const isExecutable = async (p: string) => { try { await access(p, 1); return (await stat(p)).isFile(); } catch { return false; } };
const appBinary = (app: string) => join(app, 'Contents/MacOS/PrusaSlicer');
async function appsIn(dir: string, depth = 1): Promise<string[]> {
 const out: string[] = [];
 let entries: string[] = [];
 try { entries = await readdir(dir); } catch { return out; }
 for (const e of entries) {
  if (/^PrusaSlicer.*\.app$/i.test(e)) out.push(join(dir, e));
  else if (depth > 0 && !e.endsWith('.app') && !e.startsWith('.')) out.push(...await appsIn(join(dir, e), depth - 1));
 }
 return out;
}
/** Resolution order: PRUSASLICER_PATH, Original Prusa Drivers bundle, /Applications, ~/Applications, Spotlight, PATH. Paths with spaces are fine: we only ever execFile/spawn with argument arrays. */
export async function findPrusaSlicer(): Promise<string | null> {
 const env = process.env.PRUSASLICER_PATH;
 const candidates: string[] = [];
 if (env) candidates.push(env.endsWith('.app') ? appBinary(env) : env);
 if (platform() === 'darwin') {
  candidates.push(appBinary('/Applications/Original Prusa Drivers/PrusaSlicer.app'), appBinary('/Applications/PrusaSlicer.app'));
  for (const app of [...await appsIn('/Applications'), ...await appsIn(join(homedir(), 'Applications'), 2)]) candidates.push(appBinary(app));
 }
 for (const c of candidates) if (await isExecutable(c)) return c;
 if (platform() === 'darwin') {
  try { const { stdout } = await run('mdfind', ['kMDItemCFBundleIdentifier == "com.prusa3d.slic3r"'], 5000); for (const app of stdout.split('\n').map(s => s.trim()).filter(Boolean)) if (await isExecutable(appBinary(app))) return appBinary(app); } catch { /* Spotlight unavailable */ }
 }
 const names = platform() === 'win32' ? ['prusa-slicer-console.exe'] : ['prusa-slicer', 'PrusaSlicer', 'prusaslicer'];
 const dirs = [...(process.env.PATH || '').split(delimiter), ...(platform() === 'win32' ? ['C:\\Program Files\\Prusa3D\\PrusaSlicer'] : ['/usr/bin', '/usr/local/bin', '/opt/PrusaSlicer'])];
 for (const d of dirs) for (const n of names) if (d && await isExecutable(join(d, n))) return join(d, n);
 return null;
}

type Job = { id: string; dir: string; gcode: string; filename: string; created: number };
type Abortable = { signal?: AbortSignal };
const aborted = () => httpError(499, 'The slice was cancelled.');

export function createSlicerBridge(options: BridgeOptions = {}) {
 const directory = options.libraryDir || (options.workDir ? join(options.workDir, 'library') : defaultLibraryDir());
 const accountFor = createAccess(directory);
 // A separately configured library must never recover a different installation's default cache.
 const workDir = options.workDir || process.env.SLOTLY_SLICER_DIR || (options.libraryDir || process.env.SLOTLY_LIBRARY_DIR ? join(directory, 'cache') : defaultWorkDir());
 const owner = createWorkspace({ ...options, workDir, libraryDir: directory });
 const guests = new Map<string, ReturnType<typeof createWorkspace>>();
 const loginFails = new Map<string, number[]>();
 const safeNext = (v: string | null) => v && /^\/(?!\/)/.test(v) ? v : '/';
 const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
 const sendLogin = (res: ServerResponse, status: number, nextPath: string, error = '') => {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Slotly</title><style>:root{color-scheme:light dark;--bg:#f6f6f4;--card:#fff;--fg:#18181b;--muted:#64748b;--border:#e4e4e7;--accent:#2563eb;--err:#dc2626}@media(prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#181b22;--fg:#f4f4f5;--muted:#9ca3af;--border:#272b36;--accent:#60a5fa;--err:#f87171}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--fg)}form{width:100%;max-width:360px;background:var(--card);border:1px solid var(--border);border-radius:14px;padding:28px;display:grid;gap:14px}h1{margin:0;font-size:20px;letter-spacing:-.02em}p{margin:0;font-size:13px;color:var(--muted)}label{display:grid;gap:6px;font-size:13px;font-weight:500}input{font:inherit;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:transparent;color:inherit}input:focus{outline:2px solid var(--accent);outline-offset:1px}button{font:inherit;font-weight:600;padding:10px 14px;border:0;border-radius:8px;background:var(--accent);color:#fff;cursor:pointer}.err{color:var(--err);font-size:13px}</style></head><body><form method="POST" action="/auth/login"><div><h1>Slotly</h1><p>Sign in once — stays signed in for 30 days.</p></div>${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}<input type="hidden" name="next" value="${esc(nextPath)}"><label>Username<input name="username" autocomplete="username" required autofocus></label><label>Password<input type="password" name="password" autocomplete="current-password" required></label><button type="submit">Sign in</button></form></body></html>`;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(html) });
  res.end(html);
 };
 async function handleSessionAuth(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const cfg = sessionAuthConfig();
  if (!cfg || !isProxyHostRequest(req)) return false;
  if (!verifyProxySecret(req)) throw httpError(403, 'Sign in through the configured reverse proxy to use Slotly.');
  if (url.pathname === '/auth/login') {
   const nextPath = safeNext(url.searchParams.get('next'));
   if (req.method === 'GET' || req.method === 'HEAD') {
    if (verifySessionCookie(req)) { res.writeHead(303, { Location: nextPath, 'Cache-Control': 'no-store' }); res.end(); return true; }
    sendLogin(res, 200, nextPath); return true;
   }
   if (req.method === 'POST') {
    guardOrigin(req);
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const now = Date.now(), recent = (loginFails.get(ip) || []).filter(t => now - t < 15 * 60_000);
    if (recent.length >= 10) { sendLogin(res, 429, nextPath, 'Too many sign-in attempts. Try again in a few minutes.'); return true; }
    const raw = await readForm(req);
    const form = new URLSearchParams(raw), dest = safeNext(form.get('next'));
    const uA = Buffer.from((form.get('username') || '').trim()), uB = Buffer.from(cfg.user);
    const okUser = uA.length === uB.length && timingSafeEqual(uA, uB);
    if (!okUser || !verifyPassword(form.get('password') || '', cfg.hash)) {
     recent.push(now); loginFails.set(ip, recent);
     sendLogin(res, 401, dest, 'Invalid username or password.'); return true;
    }
    loginFails.delete(ip);
    const token = signSession(cfg.user, cfg.secret);
    res.writeHead(303, { 'Set-Cookie': `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE}`, Location: dest, 'Cache-Control': 'no-store' });
    res.end(); return true;
   }
  }
  if (url.pathname === '/auth/logout' && req.method === 'POST') {
   guardOrigin(req);
   res.writeHead(303, { 'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`, Location: '/auth/login', 'Cache-Control': 'no-store' });
   res.end(); return true;
  }
  if (url.pathname.startsWith('/api/slicer/')) return false;
  if (verifySessionCookie(req)) return false;
  if (req.method === 'GET' || req.method === 'HEAD') {
   const dest = url.pathname === '/' && !url.search ? '/auth/login' : '/auth/login?next=' + encodeURIComponent(url.pathname + url.search);
   res.writeHead(302, { Location: dest, 'Cache-Control': 'no-store' }); res.end(); return true;
  }
  throw httpError(401, 'Sign in to use Slotly.');
 }
 async function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
  try {
   const url = new URL(req.url || '/', 'http://localhost');
   if (await handleSessionAuth(req, res, url)) return;
   if (!url.pathname.startsWith('/api/slicer/')) return next();
   if (req.method === 'OPTIONS') throw httpError(403, 'Cross-origin requests to the slicer bridge are not allowed.');
   const account = accountFor(req);
   requireJson(req);
   const route = url.pathname.slice('/api/slicer/'.length);
   if (req.method === 'GET' && route === 'session') return json(res, 200, { account });
   if (account === 'owner') return await owner.respond(req, res, url, route);
   if (route === 'open') throw httpError(403, 'Only the owner can open the desktop slicer.');
   // Both the archive and the rolling cache must be scoped before recovery, slicing or downloads.
   let guest = guests.get(account);
   if (!guest) {
    guest = createWorkspace({ ...options, userPresetDir: null, profilesDir: join(ROOT, 'slicer/profiles'),
     workDir: join(owner.workRoot, 'accounts', account), libraryDir: join(directory, 'accounts', account) });
    guests.set(account, guest);
   }
   await guest.respond(req, res, url, route, true);
  } catch (e) {
   const err = e as BridgeError;
   if (res.destroyed || res.writableEnded) return;
   if (req.method === 'HEAD') { if (!res.headersSent) res.writeHead(err.status || 500); return void res.end(); }
   json(res, err.status || 500, { error: err.message || 'Slicer bridge error.', log: err.log });
  }
 }
 function close() {
  for (const guest of guests.values()) guest.close();
  guests.clear();
  owner.close();
 }
 // Only for tests using a throwaway work directory.
 function cleanup() {
  close();
  rmSync(owner.workRoot, { recursive: true, force: true });
  owner.jobs.clear();
 }
 const { status, slice, open, buildConfig, workRoot, jobs } = owner;
 return { handle, status, slice, open, buildConfig, workRoot, jobs, close, cleanup };
}

function createWorkspace(options: BridgeOptions & { libraryDir: string; workDir: string }) {
 const profilesDir = options.profilesDir || process.env.SLOTLY_PROFILES_DIR || join(ROOT, 'slicer/profiles');
 const presetDir = options.userPresetDir === undefined ? defaultPresetDir() : options.userPresetDir;
 const keep = options.keepJobs ?? 48, timeoutMs = options.timeoutMs ?? 5 * 60 * 1000, maxQueue = options.maxQueue ?? 64;
 const workRoot = options.workDir;
 mkdirSync(workRoot, { recursive: true, mode: 0o700 });
 const jobs = restoreJobs(workRoot, keep);
 const directory = options.libraryDir;
 let archive: ReturnType<typeof openLibrary> | undefined;
 function library() {
  if (!archive) {
   const db = openLibrary(directory);
   try { db.recover(jobs.values()); archive = db; }
   catch (e) { db.close(); throw e; }
  }
  return archive;
 }
 let binary: { path: string | null; version: string | null; at: number; error?: string } | null = null;
 let chain: Promise<unknown> = Promise.resolve(), busy = false, queued = 0;

 async function slicer() {
  if (binary && (binary.path ? Date.now() - binary.at < 5 * 60_000 : Date.now() - binary.at < 10_000)) return binary;
  const path = options.binary || await findPrusaSlicer();
  let version: string | null = null, error: string | undefined;
  if (path) try { const { stdout, stderr } = await run(path, ['--help'], 20000); version = (stdout + stderr).match(/PrusaSlicer-([\w.+-]+)/)?.[1] || null; } catch (e) { const out = `${(e as { stdout?: string }).stdout || ''}`; version = out.match(/PrusaSlicer-([\w.+-]+)/)?.[1] || null; if (!version) error = `PrusaSlicer at ${path} did not start: ${(e as Error).message}`; }
  binary = { path, version, at: Date.now(), error: path ? error : 'PrusaSlicer was not found. Install it or set PRUSASLICER_PATH to its executable.' };
  return binary;
 }

 async function loadProfiles(): Promise<{ info: ProfileInfo; values: Ini }[]> {
  let files: string[] = [];
  try { files = (await readdir(profilesDir)).filter(f => f.endsWith('.ini')).sort(); } catch { return []; }
  const out: { info: ProfileInfo; values: Ini }[] = [];
  for (const f of files) {
   const { values, name, description } = parseIni(await readFile(join(profilesDir, f), 'utf8'));
   if (!values.has('bed_shape') || !values.has('layer_height') || !values.has('start_gcode')) continue; // full profiles only
   const id = f.slice(0, -4), strip = (s?: string) => s?.replace(/^"|"$/g, '');
   out.push({ values, info: { id, name: name || strip(values.get('printer_settings_id')) || id, description, source: id === DEFAULT_PROFILE ? 'slotly' : 'custom', printer: strip(values.get('printer_settings_id')), print: strip(values.get('print_settings_id')), filament: strip(values.get('filament_settings_id')), bed: parseBedShape(values.get('bed_shape')), maxHeight: Number(values.get('max_print_height')) || 0, nozzle: Number(values.get('nozzle_diameter')?.split(',')[0]) || undefined, gcodeFlavor: values.get('gcode_flavor'), defaults: profileDefaults(values), settings: advancedSettings(values) } });
  }
  return out.sort((a, b) => (a.info.id === DEFAULT_PROFILE ? -1 : b.info.id === DEFAULT_PROFILE ? 1 : a.info.name.localeCompare(b.info.name)));
 }
 async function loadFilaments(): Promise<{ info: FilamentInfo; values: Ini }[]> {
  if (!presetDir) return [];
  const dir = join(presetDir, 'filament');
  let files: string[] = [];
  try { files = (await readdir(dir)).filter(f => f.endsWith('.ini')).sort((a, b) => a.localeCompare(b)); } catch { return []; }
  const out: { info: FilamentInfo; values: Ini }[] = [];
  for (const f of files) {
   const { values } = parseIni(await readFile(join(dir, f), 'utf8')), id = f.slice(0, -4);
   out.push({ values, info: { id, name: id, source: 'prusaslicer', type: values.get('filament_type')?.replace(/"/g, ''), defaults: profileDefaults(values) } });
  }
  return out;
 }

 /** Merge base profile + filament preset + overrides into the INI PrusaSlicer loads. */
 async function buildConfig(req: Pick<SliceRequest, 'profileId' | 'filamentId' | 'overrides' | 'advanced'>) {
  const profiles = await loadProfiles(), profile = profiles.find(p => p.info.id === (req.profileId || DEFAULT_PROFILE)) || (!req.profileId ? profiles[0] : undefined);
  if (!profile) throw httpError(400, `Unknown slicer profile "${req.profileId}".`);
  let values = profile.values;
  const notes: string[] = [];
  if (req.filamentId) {
   const filament = (await loadFilaments()).find(f => f.info.id === req.filamentId);
   if (!filament) throw httpError(400, `Unknown filament preset "${req.filamentId}".`);
   const { merged, applied } = mergePreset(values, filament.values);
   values = merged; values.set('filament_settings_id', `"${filament.info.id.replace(/"/g, '')}"`);
   notes.push(`Filament preset "${filament.info.id}" applied ${applied.length} setting${applied.length === 1 ? '' : 's'}.`);
  } else values = new Map(values);
  const quick = validateOverrides(req.overrides), advanced = validateAdvanced(req.advanced, profile.values), errors = [...quick.errors, ...advanced.errors];
  if (errors.length) throw httpError(400, errors.join(' '));
  for (const [k, v] of Object.entries({ ...advanced.values, ...quick.values })) values.set(k, v);
  values.set('binary_gcode', '0');
  values.set('post_process', '');
  return { profile, values, notes };
 }

 async function remember(job: Job) {
  await writeFile(join(job.dir, 'job.json'), JSON.stringify({ id: job.id, filename: job.filename, created: job.created }));
  jobs.set(job.id, job);
  while (jobs.size > keep) { const [oldest] = jobs.values(); jobs.delete(oldest.id); await rm(oldest.dir, { recursive: true, force: true }); }
 }

 /** Sanitize the incoming 3MF: keep only the core model parts (drops any embedded slicer configs) and center it on the profile bed. */
 function prepare3MF(b64: string, bed: BedRect | undefined, slotlyBed: SliceRequest['bed']) {
  if (typeof b64 !== 'string' || !b64) throw httpError(400, 'Missing plate 3MF (base64 "plate").');
  let zip: Record<string, Uint8Array>;
  try { zip = unzipSync(new Uint8Array(Buffer.from(b64, 'base64'))); } catch { throw httpError(400, 'The plate is not a valid 3MF archive.'); }
  const model = zip['3D/3dmodel.model'];
  if (!model) throw httpError(400, 'The 3MF has no 3D/3dmodel.model.');
  const offset = plateOffset(bed, slotlyBed);
  const placed = translateBuildItems(strFromU8(model), offset.x, offset.y);
  const files: Record<string, Uint8Array> = { '3D/3dmodel.model': strToU8(placed) };
  for (const k of ['[Content_Types].xml', '_rels/.rels']) if (zip[k]) files[k] = zip[k];
  return { bytes: zipSync(files), offset, parts: modelFootprints(placed) };
 }

 async function slice(req: SliceRequest, { signal }: Abortable = {}): Promise<SliceResponse> {
  if (signal?.aborted) throw aborted();
  checkRequest(req);
  const design = req.snapshot ? snapshot(req.snapshot) : undefined;
  const bin = await slicer();
  if (!bin.path) throw httpError(503, bin.error || 'PrusaSlicer is not available.');
  const { profile, values, notes } = await buildConfig(req);
  const bed = profile.info.bed, { bytes, offset, parts } = prepare3MF(req.plate, bed, req.bed);
  const plateIndex = Number.isInteger(req.plateIndex) && req.plateIndex! >= 0 ? req.plateIndex! : 0;
  const warnings: string[] = [];
  // PrusaSlicer drops objects outside the printable area without failing, so a plate that does not fit is an error, never a warning.
  if (!offset.fits && req.bed) throw httpError(422, `The Design printer's ${req.bed.width} × ${req.bed.length} mm bed is larger than this profile's ${bed!.width} × ${bed!.length} mm bed. Pick the matching printer in Design (or a profile for that printer).`);
  const placement = placementErrors(parts, bed, profile.info.maxHeight);
  if (placement.length) throw httpError(422, `${placement.join(' ')} Pick the matching printer in Design.`);
  if (req.bed?.height && profile.info.maxHeight && req.bed.height > profile.info.maxHeight + 1e-6) warnings.push(`The Design printer allows ${req.bed.height} mm, but the profile allows ${profile.info.maxHeight} mm.`);
  const id = randomUUID(), dir = join(workRoot, id);
  await mkdir(dir, { recursive: true });
  const input = join(dir, `plate-${String(plateIndex + 1).padStart(2, '0')}.3mf`), config = join(dir, 'profile.ini'), output = join(dir, 'plate.gcode');
  await writeFile(input, bytes);
  await writeFile(config, serializeIni(values));
  const started = Date.now();
  const log = await new Promise<string>((ok, fail) => {
   const child = spawn(bin.path!, ['--export-gcode', '--load', config, '--dont-arrange', '--output', output, input], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
   let text = '';
   const add = (b: Buffer) => { text += b.toString(); if (text.length > 200_000) text = text.slice(-100_000); };
   child.stdout.on('data', add); child.stderr.on('data', add);
   const timer = setTimeout(() => { child.kill('SIGKILL'); fail(httpError(504, `PrusaSlicer did not finish within ${Math.round(timeoutMs / 1000)} s.`, text)); }, timeoutMs);
   const onAbort = () => { child.kill('SIGKILL'); fail(aborted()); };
   signal?.addEventListener('abort', onAbort, { once: true });
   const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
   child.on('error', e => { done(); fail(httpError(500, `Could not start PrusaSlicer: ${e.message}`, text)); });
   child.on('close', code => { done(); code === 0 && existsSync(output) ? ok(text) : fail(signal?.aborted ? aborted() : httpError(422, lastError(text) || `PrusaSlicer exited with code ${code}.`, text)); });
  }).catch(async e => { await rm(dir, { recursive: true, force: true }); throw e; });
  let gcode = await readFile(output, 'utf8');
  const { stats, extents, hits } = parseGcodeStats(gcode, parts);
  // Safety net: a result that extrudes nothing, leaves the bed or misses a part is never offered for printing.
  const problems = [...extentProblems(extents, bed, profile.info.maxHeight), ...missingParts(parts, hits)];
  if (problems.length) { await rm(dir, { recursive: true, force: true }); throw httpError(422, problems.join(' '), log); }
  // The CLI renders no previews: embed Slotly's own plate drawing so Moonraker/Mainsail and the job strip show the plate.
  if (parts.length) { gcode = injectThumbnails(gcode, [32, 300].map(n => ({ width: n, height: n, png: encodePng(n, n, plateThumbnail(n, parts, bed), b => deflateSync(b)) }))); await writeFile(output, gcode); }
  for (const line of log.split('\n')) if (/warning/i.test(line) && !warnings.includes(line.trim())) warnings.push(line.trim());
  const record = { id, created: Date.now(), filename: gcodeFilename(plateIndex, values, req.name, req.version), source: 'slice' as const, stats, warnings, profile: profile.info.name };
  try { library().store(record, Buffer.from(gcode), bytes, design); }
  catch (e) { await rm(dir, { recursive: true, force: true }); throw httpError(500, 'Could not archive this slice. Check library storage and try again.'); }
  const { filename, created } = record;
  const version = Number(filename.match(/_v(\d+)_/)?.[1]) || undefined;
  await rm(input, { force: true }); await rm(config, { force: true });
  await remember({ id, dir, gcode: output, filename, created });
  return { jobId: id, filename, version, stats, warnings, log: [...notes, log.trim()].filter(Boolean).join('\n').slice(-20_000), offset: { x: offset.x, y: offset.y }, extents, profile: { id: profile.info.id, bed, maxHeight: profile.info.maxHeight }, durationMs: Date.now() - started };
 }
 /** One PrusaSlicer at a time; requests queue up. */
 function enqueue<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (queued >= maxQueue) return Promise.reject(httpError(429, `${queued} slices are already waiting. Try again when they finish.`));
  queued++;
  // A request whose client went away while waiting is skipped without starting PrusaSlicer.
  const next = chain.then(async () => { queued--; if (signal?.aborted) throw aborted(); busy = true; try { return await task(); } finally { busy = false; } });
  chain = next.catch(() => undefined);
  return next;
 }

 async function open(req: OpenRequest) {
  checkRequest(req);
  const bin = await slicer();
  if (!bin.path) throw httpError(503, bin.error || 'PrusaSlicer is not available.');
  const profile = (await loadProfiles()).find(p => p.info.id === (req.profileId || DEFAULT_PROFILE));
  const { bytes } = prepare3MF(req.plate, profile?.info.bed, req.bed);
  const dir = join(workRoot, 'open'); await mkdir(dir, { recursive: true });
  // Keep the last few opened plates (the desktop app may still be reading them), drop older ones.
  const old = (await readdir(dir)).filter(f => f.endsWith('.3mf')).sort((a, b) => a.slice(-12).localeCompare(b.slice(-12))).reverse().slice(9);
  await Promise.all(old.map(f => rm(join(dir, f), { force: true })));
  const file = join(dir, `slotly-plate-${String((req.plateIndex ?? 0) + 1).padStart(2, '0')}-${Date.now().toString(36)}.3mf`);
  await writeFile(file, bytes);
  const app = bin.path.includes(`.app${sep}`) ? bin.path.slice(0, bin.path.indexOf(`.app${sep}`) + 4) : null;
  if (platform() === 'darwin' && app) await run('open', ['-a', app, file]);
  else spawn(bin.path, [file], { detached: true, stdio: 'ignore' }).unref();
  return { ok: true, file };
 }
 /** One desktop launch at a time, at most one every 2 s (each call starts or focuses the PrusaSlicer app). */
 let opening: Promise<unknown> | null = null, lastOpen = 0;
 async function openLimited(req: OpenRequest) {
  if (opening || Date.now() - lastOpen < 2000) throw httpError(429, 'PrusaSlicer is already opening. Try again in a moment.');
  const p = open(req);
  opening = p;
  try { return await p; } finally { opening = null; lastOpen = Date.now(); }
 }

 async function status(): Promise<SlicerStatus> {
  const [bin, profiles, filaments] = await Promise.all([slicer(), loadProfiles(), loadFilaments()]);
  return { available: !!bin.path && !bin.error && profiles.length > 0, binary: bin.path, version: bin.version, error: bin.error || (profiles.length ? undefined : `No slicer profiles found in ${profilesDir}.`), busy, queued, profiles: profiles.map(p => p.info), filaments: filaments.map(f => f.info), defaultProfile: profiles[0]?.info.id ?? null, userPresetDir: presetDir, jobs: jobs.size };
 }

 async function respond(req: IncomingMessage, res: ServerResponse, url: URL, route: string, guest = false) {
  if (req.method === 'GET' && route === 'library') return json(res, 200, library().catalog());
  if (req.method === 'POST' && route === 'library/design') return json(res, 201, { id: library().save(await readJson(req)) });
  if (req.method === 'POST' && route === 'library/import') return json(res, 201, { id: library().importFile(await readJson(req)) });
  if (req.method === 'POST' && route === 'library/history') {
   library().history(await readJson(req)); return json(res, 200, { ok: true });
  }
  const archived = route.match(/^library\/([0-9a-f-]{36})\/(gcode|3mf)$/);
  if (req.method === 'GET' && archived) {
   const { bytes, filename } = library().file(archived[1], archived[2] === '3mf');
   res.writeHead(200, { 'Content-Type': archived[2] === '3mf' ? 'model/3mf' : 'text/x-gcode', 'Content-Length': bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}` });
   res.end(bytes); return;
  }
  if (req.method === 'GET' && route === 'status') {
   const info = await status();
   if (guest && info.binary) info.binary = 'PrusaSlicer';
   return json(res, 200, info);
  }
  if (req.method === 'POST' && route === 'slice') {
   const body = await readJson<SliceRequest>(req), ctrl = new AbortController();
   res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
   return json(res, 200, await enqueue(() => slice(body, { signal: ctrl.signal }), ctrl.signal));
  }
  if (req.method === 'POST' && route === 'open') return json(res, 200, await openLimited(await readJson<OpenRequest>(req)));
  const m = route.match(/^gcode\/([0-9a-f-]{36})$/);
  if ((req.method === 'GET' || req.method === 'HEAD') && m) {
   const job = jobs.get(m[1]);
   if (!job || !existsSync(job.gcode)) throw httpError(404, 'This slice is no longer available. Slice the plate again.');
   const size = (await stat(job.gcode)).size;
   res.writeHead(200, { 'Content-Type': 'text/x-gcode; charset=utf-8', 'Content-Length': size, 'Cache-Control': 'no-store', 'X-Slotly-Filename': job.filename, 'Content-Disposition': `${url.searchParams.get('inline') ? 'inline' : 'attachment'}; filename="${job.filename}"` });
   if (req.method === 'HEAD') return void res.end();
   const stream = createReadStream(job.gcode);
   stream.on('error', () => res.destroy());
   res.on('close', () => stream.destroy());
   stream.pipe(res);
   return;
  }
  throw httpError(404, `No slicer endpoint ${req.method} /api/slicer/${route}.`);
 }
 function close() { archive?.close(); archive = undefined; }
 return { respond, status, slice: (r: SliceRequest, opts: Abortable = {}) => enqueue(() => slice(r, opts), opts.signal), open, buildConfig, close, workRoot, jobs };
}

/** Reload results kept by an earlier run: the newest `keep` survive; older ones and unfinished folders are removed. */
function restoreJobs(root: string, keep: number): Map<string, Job> {
 const found: Job[] = [];
 let entries: string[] = [];
 try { entries = readdirSync(root); } catch { return new Map(); }
 for (const name of entries) {
  if (!JOB_ID.test(name)) continue;
  const dir = join(root, name), gcode = join(dir, 'plate.gcode');
  try {
   const meta = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8')) as Partial<Job>;
   if (meta.id !== name || typeof meta.filename !== 'string' || !/^[\w.-]+\.gcode$/.test(meta.filename) || !statSync(gcode).isFile()) throw new Error('incomplete');
   found.push({ id: name, dir, gcode, filename: meta.filename, created: Number(meta.created) || 0 });
  } catch { rmSync(dir, { recursive: true, force: true }); }
 }
 found.sort((a, b) => a.created - b.created);
 for (const old of found.splice(0, Math.max(0, found.length - keep))) rmSync(old.dir, { recursive: true, force: true });
 return new Map(found.map(j => [j.id, j]));
}
/** Settings the Slicing tab may offer as advanced overrides: allowlisted tuning keys with single-line values. */
function advancedSettings(values: Ini): Record<string, string> {
 const out: Record<string, string> = {};
 for (const [k, v] of [...values].sort(([a], [b]) => a.localeCompare(b))) if (isAdvancedKey(k) && v.length <= 200 && !/[\r\n]|\\n|[{}]/.test(v)) out[k] = v;
 return out;
}
/** Shape checks for request fields the bridge uses directly (the 3MF and the settings are validated separately). */
function checkRequest(req: Partial<SliceRequest>) {
 if (!req || typeof req !== 'object' || Array.isArray(req)) throw httpError(400, 'Send a JSON object.');
 if (req.plateIndex !== undefined && !(Number.isInteger(req.plateIndex) && req.plateIndex >= 0 && req.plateIndex < 10000)) throw httpError(400, 'plateIndex must be a whole number from 0.');
 if (req.name !== undefined && (typeof req.name !== 'string' || req.name.length > 80)) throw httpError(400, 'name must be text of at most 80 characters.');
 if (req.version !== undefined && !(Number.isInteger(req.version) && req.version > 0 && req.version < 100000)) throw httpError(400, 'version must be a positive whole number.');
 for (const k of ['profileId', 'filamentId'] as const) if (req[k] != null && (typeof req[k] !== 'string' || req[k]!.length > 200)) throw httpError(400, `${k} must be text.`);
 const bed = req.bed;
 if (bed !== undefined && (typeof bed !== 'object' || bed === null || ![bed.width, bed.length].every(n => typeof n === 'number' && n > 0 && n <= 5000) || (bed.height !== undefined && !(typeof bed.height === 'number' && bed.height > 0 && bed.height <= 5000)))) throw httpError(400, 'bed must give width and length in millimeters.');
}

type BridgeError = Error & { status?: number; log?: string };
const httpError = (status: number, message: string, log?: string): BridgeError => Object.assign(new Error(message), { status, log });
const lastError = (log: string) => log.split('\n').map(s => s.trim()).filter(s => /error|failed|cannot|could not|empty|outside/i.test(s)).pop();
export function guard(req: IncomingMessage) {
 guardOrigin(req);
 requireJson(req);
}
function requireJson(req: IncomingMessage) {
 if (req.method === 'POST' && !String(req.headers['content-type'] || '').startsWith('application/json')) throw httpError(415, 'Send JSON.');
}
function json(res: ServerResponse, status: number, body: unknown) {
 if (res.headersSent) return res.end();
 const text = JSON.stringify(body);
 res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) });
 res.end(text);
}
function readForm(req: IncomingMessage): Promise<string> {
 return new Promise((ok, fail) => {
  const chunks: Buffer[] = []; let size = 0;
  req.on('data', (c: Buffer) => { size += c.length; if (size > 4096) { fail(httpError(413, 'Request too large.')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
  req.on('error', fail);
 });
}
function readJson<T>(req: IncomingMessage): Promise<T> {
 return new Promise((ok, fail) => {
  const chunks: Buffer[] = []; let size = 0;
  req.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BODY) { fail(httpError(413, 'The plate is too large.')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T); } catch { fail(httpError(400, 'Invalid JSON body.')); } });
  req.on('error', fail);
 });
}

/** Vite plugin: registers the bridge for `vite` (dev) and `vite preview`. */
export function slicerBridge(options: BridgeOptions = {}): Plugin {
 let bridge: ReturnType<typeof createSlicerBridge> | null = null;
 const get = () => bridge ??= createSlicerBridge(options);
 const exit = () => bridge?.close();
 return {
  name: 'slotly-slicer-bridge',
  configureServer(server) { server.middlewares.use((req, res, next) => void get().handle(req, res, next)); server.httpServer?.once('close', exit); process.once('exit', exit); },
  configurePreviewServer(server) { server.middlewares.use((req, res, next) => void get().handle(req, res, next)); server.httpServer?.once('close', exit); process.once('exit', exit); },
 };
}
