import { defineConfig, type ProxyOptions } from 'vite';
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
export default defineConfig({
 plugins: [react(), slicerBridge()],
 server: { cors: false, allowedHosts, proxy: moonraker },
 preview: { cors: false, allowedHosts, proxy: moonraker },
});
