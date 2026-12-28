import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { defineConfig, type ProxyOptions, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import type { ClientRequest } from 'node:http';
import { createAccess, proxyAllowedHosts } from './server/access.ts';
import { slicerBridge } from './server/slicer-bridge.ts';

// Moonraker, same-origin under /moonraker: lets a phone on the tailnet (an https page that can't call http://mainsailos.local
// and may not be on the printer's LAN) reach the printer through this computer. Override the target with SLOTLY_PRINTER.
const printer = process.env.SLOTLY_PRINTER || 'http://mainsailos.local';
const accountFor = createAccess();
function stripIdentity(r: ClientRequest) {
 for (const key of r.getHeaderNames()) if (/^(authorization$|cookie$|origin$|forwarded$|x-forwarded-|tailscale-|x-slotly-)/.test(key)) r.removeHeader(key);
}
const moonraker: Record<string, ProxyOptions> = {
 '/moonraker': {
  target: printer, changeOrigin: true, ws: true, rewrite: p => p.replace(/^\/moonraker/, '') || '/',
  // Vite calls bypass before both HTTP requests and WebSocket upgrades.
  bypass(req) {
   try { if (accountFor(req) === 'owner') return; } catch { /* deny */ }
   return false;
  },
  // Moonraker checks Origin against cors_domains; through the proxy the request is same-origin, so drop it.
  configure: proxy => { proxy.on('proxyReq', stripIdentity); proxy.on('proxyReqWs', stripIdentity); },
 },
};
// The slicer bridge adds /api/slicer/* to both `vite` and `vite preview` (local use only; it answers same-origin loopback callers).
// CORS is off: Slotly is served from its own origin, and no other local page should be able to call the bridge.
// `.ts.net`: `tailscale serve` (tailnet-only HTTPS) proxies to this server from loopback under the machine's tailnet name.
const allowedHosts = ['.ts.net', ...proxyAllowedHosts()];
const own: UserConfig = {
 plugins: [react(), slicerBridge()],
 define: { __SLOTLY_PUBLIC__: false },
 server: { cors: false, allowedHosts, proxy: moonraker },
 preview: { cors: false, allowedHosts, proxy: moonraker },
};
/**
 * The public site (npm run site:build): static files only, without the bridge, the printer proxy or anything else of this
 * computer. Its public folder is .site/public: the engine and presets (site/fetch.mjs), plus the files tracked in site/ and public/.
 */
const isolation = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
/** What search results and shared links show. */
const siteHead = (html: string) => {
 const title = 'Slotly: 3D-printed drawer organizers, made to measure', text = 'Type in the size of your drawer or shelf, divide it as you like, and get trays that fit your 3D printer: G-code, 3MF or STL. Free, no account, everything stays in your browser.';
 const next = html.replace(/<title>.*?<\/title>/, `<title>${title}</title>`).replace(/(<meta name="description" content=")[^"]*/, `$1${text}`)
  // printables:app proves to Printables, which checks it every day, that the listing and this site have the same owner.
  .replace('</head>', `<meta name="printables:app" content="https://www.printables.com/app/eZxkDR4"/>\n<meta property="og:type" content="website"/>\n<meta property="og:title" content="${title}"/>\n<meta property="og:description" content="${text}"/>\n</head>`);
 if (!next.includes(`<title>${title}`) || !next.includes(`content="${text}`)) throw new Error('index.html changed: the public title or description was not set.');
 return next;
};
const site = (): UserConfig => {
 if (!existsSync('.site/public/engine')) throw new Error('Run `npm run site:fetch` first: it downloads the slicing engine.');
 rmSync('.site/public/printers', { recursive: true, force: true }); // printers taken off the list
 for (const [from, to] of [['public', ''], ['site/printers.json', 'printers/printers.json'], ['site/presets', 'printers/presets'], ['site/_headers', '_headers'], ['site/404.html', '404.html']]) cpSync(from, `.site/public/${to}`, { recursive: true });
 return {
  plugins: [react(), { name: 'slotly-site-head', transformIndexHtml: { order: 'pre', handler: siteHead } }], define: { __SLOTLY_PUBLIC__: true }, publicDir: '.site/public', build: { outDir: 'dist-public', emptyOutDir: true },
  server: { headers: isolation }, preview: { headers: isolation },
 };
};
/** For the About page (src/site.ts). Nothing here can stop a build: what is not known is left out. */
async function release() {
 // `git archive`, which the home server builds from, writes the commit into version.txt (.gitattributes); a checkout asks git.
 let made = ''; try { made = readFileSync('version.txt', 'utf8').trim(); if (made.startsWith('$')) made = execFileSync('git', ['log', '-1', '--format=%h %cs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { made = ''; }
 let stars = 0; try {
  const token = process.env.GITHUB_TOKEN, r = await fetch('https://api.github.com/repos/breadowners/slotly', { headers: { 'User-Agent': 'slotly-build', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(5000) });
  const n = r.ok ? (await r.json() as { stargazers_count?: unknown }).stargazers_count : 0; if (Number.isInteger(n)) stars = n as number;
 } catch { /* no network: no number */ }
 const [commit = '', date = ''] = made.split(' ');
 return { commit, date, stars };
}
export default defineConfig(async ({ mode, command }) => {
 const config = mode === 'public' ? site() : own;
 return command === 'build' ? { ...config, define: { ...config.define, __SLOTLY_RELEASE__: await release() } } : config;
});
