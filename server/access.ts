import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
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
const unauthorized = (message: string) => Object.assign(new Error(message), { status: 401 });

export const SESSION_COOKIE = 'slotly_session';
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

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
export function hashPassword(password: string) {
 const salt = randomBytes(16).toString('hex');
 const key = scryptSync(password, salt, 32).toString('hex');
 return `scrypt$${salt}$${key}`;
}
export function verifyPassword(password: string, stored: string) {
 const parts = stored.split('$');
 if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) return false;
 try {
  const actual = scryptSync(password, parts[1], 32);
  const expected = Buffer.from(parts[2], 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
 } catch { return false; }
}
export function sessionAuthConfig() {
 const user = process.env.SLOTLY_AUTH_USER?.trim() || '';
 const hash = process.env.SLOTLY_AUTH_HASH?.trim() || '';
 const secret = process.env.SLOTLY_SESSION_SECRET?.trim() || '';
 if (!user || !hash.startsWith('scrypt$') || secret.length < 16) return null;
 return { user, hash, secret };
}
export function signSession(user: string, secret: string, maxAgeSeconds = SESSION_MAX_AGE) {
 const payload = Buffer.from(JSON.stringify({ u: user, exp: Date.now() + maxAgeSeconds * 1000 })).toString('base64url');
 const sig = createHmac('sha256', secret).update(payload).digest('base64url');
 return `${payload}.${sig}`;
}
function readCookie(req: IncomingMessage, name: string) {
 const raw = req.headers.cookie;
 if (!raw) return undefined;
 for (const part of raw.split(';')) {
  const idx = part.indexOf('=');
  if (idx < 0) continue;
  if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
 }
 return undefined;
}
export function verifySessionCookie(req: IncomingMessage) {
 const cfg = sessionAuthConfig();
 if (!cfg) return false;
 const token = readCookie(req, SESSION_COOKIE);
 if (!token) return false;
 const dot = token.indexOf('.');
 if (dot <= 0 || dot !== token.lastIndexOf('.')) return false;
 const payload = token.slice(0, dot), sig = token.slice(dot + 1);
 const expected = createHmac('sha256', cfg.secret).update(payload).digest('base64url');
 const a = Buffer.from(sig), b = Buffer.from(expected);
 if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
 try {
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u?: unknown; exp?: unknown };
  return data.u === cfg.user && typeof data.exp === 'number' && data.exp > Date.now();
 } catch { return false; }
}
export function isProxyHostRequest(req: IncomingMessage) {
 const secret = proxySecret();
 if (!secret) return false;
 const host = (req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
 return new Set(proxyAllowedHosts()).has(host);
}
export function verifyProxySecret(req: IncomingMessage) {
 const secret = proxySecret();
 return Boolean(secret) && loopback.has(req.socket.remoteAddress || '') && secretMatches(req.headers['x-slotly-proxy-secret'], secret);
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
    if (sessionAuthConfig() && !verifySessionCookie(req)) throw unauthorized('Sign in to use Slotly.');
    return 'owner';
   }
  }
  if (typeof login !== 'string' || !login.trim() || login.includes(',')) throw forbidden('Sign in through Tailscale Serve to use Slotly.');
  const id = loginId(login);
  return id === owner ? 'owner' : id;
 };
}
