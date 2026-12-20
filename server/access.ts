import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const defaultLibraryDir = () => process.env.SLOTLY_LIBRARY_DIR || join(homedir(), '.slotly', 'library');
export const loginId = (login: string) => createHash('sha256').update(login.trim().toLowerCase()).digest('hex');
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const local = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const tailnet = /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/;
const forbidden = (message: string) => Object.assign(new Error(message), { status: 403 });

export function proxyAllowedHosts() {
 return (process.env.SLOTLY_ALLOWED_HOSTS || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
}
function proxySecret() {
 const s = process.env.SLOTLY_PROXY_SECRET?.trim() || '';
 return s.length >= 16 ? s : '';
}
function secretMatches(header: string | string[] | undefined, expected: string) {
 if (!expected || typeof header !== 'string') return false;
 const a = Buffer.from(header), b = Buffer.from(expected);
 return a.length === b.length && timingSafeEqual(a, b);
}

function ownerId(directory: string) {
 const login = process.env.SLOTLY_OWNER_LOGIN?.trim();
 if (login) return loginId(login);
 try { return readFileSync(join(directory, 'owner.sha256'), 'utf8').trim(); }
 catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  return undefined; // A remote visitor can never claim an unconfigured installation.
 }
}

// Only trusted local processes and Tailscale Serve may reach this port. Serve strips client-supplied
// identity headers and adds its own. Never put a generic forwarding proxy in front of this listener.
export function guardOrigin(req: IncomingMessage) {
 if (!loopback.has(req.socket.remoteAddress || '')) throw forbidden('The slicer bridge only accepts requests from this computer.');
 const authority = (req.headers.host || '').toLowerCase(), host = authority.replace(/:\d+$/, '');
 const trustedHosts = proxySecret() ? new Set(proxyAllowedHosts()) : undefined;
 if (!local.has(host) && !tailnet.test(host) && !trustedHosts?.has(host)) throw forbidden('Open Slotly via http://localhost to use the slicer.');
 const origin = req.headers.origin;
 if (origin !== undefined) {
  let ok = false;
  try { const u = new URL(origin); ok = (u.protocol === 'http:' || u.protocol === 'https:') && u.host.toLowerCase() === new URL(`${u.protocol}//${authority}`).host.toLowerCase(); } catch { /* malformed or opaque origin */ }
  if (!ok) throw forbidden('Cross-origin requests to the slicer bridge are not allowed.');
 }
 const site = req.headers['sec-fetch-site'];
 if (site && site !== 'same-origin' && site !== 'none') throw forbidden('Cross-site requests to the slicer bridge are not allowed.');
 return local.has(host);
}

export function createAccess(directory = defaultLibraryDir()) {
 const owner = ownerId(directory);
 return (req: IncomingMessage) => {
  const direct = guardOrigin(req);
  const login = req.headers['tailscale-user-login'];
  if (direct) {
   if (Object.keys(req.headers).some(key => /^(forwarded$|x-forwarded-|tailscale-)/.test(key)))
    throw forbidden('Forwarded requests require a private Tailscale Serve address.');
   return 'owner';
  }
  const secret = proxySecret();
  if (secret) {
   const host = (req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
   if (new Set(proxyAllowedHosts()).has(host)) {
    if (!secretMatches(req.headers['x-slotly-proxy-secret'], secret)) throw forbidden('Sign in through the configured reverse proxy to use Slotly.');
    return 'owner';
   }
  }
  if (typeof login !== 'string' || !login.trim() || login.includes(',')) throw forbidden('Sign in through Tailscale Serve to use Slotly.');
  const id = loginId(login);
  return id === owner ? 'owner' : id;
 };
}
