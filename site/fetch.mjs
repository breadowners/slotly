/**
 * Prepares `.site/`: the slicing engine and the printer settings the public build serves (npm run site:fetch).
 * Both are AGPL-3.0 releases of the Muon3D Slicer Engine (OrcaSlicer in WebAssembly); they are downloaded, checked
 * against site/engine.json and copied unmodified, with their licence, notice and source files next to them.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), out = join(root, '.site'), pins = JSON.parse(readFileSync(join(root, 'site/engine.json'), 'utf8'));
const sha = b => createHash('sha256').update(b).digest('hex');

async function unpacked(kind) {
 const { url, sha256, version } = pins[kind], archive = join(out, 'download', `${kind}-${version}.tgz`), dir = join(out, 'download', `${kind}-${version}`);
 mkdirSync(dirname(archive), { recursive: true });
 if (!existsSync(archive) || sha(readFileSync(archive)) !== sha256) {
  console.log(`Downloading ${kind} ${version}…`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (sha(bytes) !== sha256) throw new Error(`${kind} ${version} does not match its checksum in site/engine.json. Nothing was installed.`);
  writeFileSync(archive, bytes);
 }
 rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
 execFileSync('tar', ['-xzf', archive, '-C', dir]);
 return join(dir, readdirSync(dir)[0]);
}

const [engine, profiles] = await Promise.all([unpacked('engine'), unpacked('profiles')]);
const site = join(out, 'public');
rmSync(site, { recursive: true, force: true });

// Engine: the single-core and multi-core builds. The host compresses files itself, so the .br/.gz copies stay out,
// as does the 64-bit variant, which Slotly never loads.
const version = pins.engine.version, to = join(site, 'engine', version);
cpSync(engine, to, { recursive: true, filter: f => !/\.(br|gz)$|engine-mt64/.test(f) });
const host = JSON.parse(readFileSync(join(engine, 'manifest.json'), 'utf8')).host.file;
// 0.6.1 reads the global `SharedArrayBuffer`, which browsers only define on isolated pages, and fails to start without
// it. slotly-shim.js gives it a name to compare against; the engine's own files are served as released.
writeFileSync(join(to, 'slotly-shim.js'), "if (typeof SharedArrayBuffer === 'undefined') globalThis.SharedArrayBuffer = class SharedArrayBuffer {};\n");
writeFileSync(join(to, 'slotly-worker.js'), `import './slotly-shim.js';\nimport './${host}';\n`);

// Printer settings: the presets only, without 15 MB of bed models and pictures.
const set = join(profiles, 'profiles', pins.profiles.version), index = readdirSync(set).find(f => /^index\..*\.json$/.test(f)), into = join(site, 'profiles', pins.profiles.version);
mkdirSync(into, { recursive: true });
cpSync(join(set, 'vendors'), join(into, 'vendors'), { recursive: true });
cpSync(join(set, index), join(into, 'index.json')); cpSync(join(set, 'SOURCE.json'), join(into, 'SOURCE.json')); cpSync(join(profiles, 'LICENSE'), join(into, 'LICENSE'));
console.log(`Ready: .site/public (engine ${version}, printer settings ${pins.profiles.version})`);
