/**
 * Moonraker client: JSON-RPC over the websocket (ws://host/websocket) with auto-reconnect,
 * and an HTTP fallback (REST endpoints + status polling) when the socket is unavailable.
 * Works in the browser and in Node ≥ 22 (global WebSocket/fetch), so it is tested against tools/mock-moonraker.mjs.
 *
 * Write methods (print start/pause/cancel, emergency stop, gcode, uploads, queue changes) move a real machine:
 * the UI must confirm before calling them.
 */

export const DEFAULT_PRINTER_URL = 'http://mainsailos.local';
/** Away from this computer (e.g. a phone via `tailscale serve`), go through the dev server's same-origin /moonraker proxy (vite.config.ts). */
export function defaultPrinterUrl(): string {
 if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol) || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return DEFAULT_PRINTER_URL;
 return `${location.origin}/moonraker`;
}
/** Objects the Manufacturing tab subscribes to (null = all fields). */
export const DEFAULT_SUBSCRIPTION: Record<string, string[] | null> = { print_stats: null, virtual_sdcard: null, display_status: null, extruder: null, heater_bed: null, toolhead: null, idle_timeout: null, webhooks: null };
export const SLOTLY_DIR = 'slotly';

export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'closed';
export type Transport = 'websocket' | 'http' | null;
export type KlippyState = 'ready' | 'startup' | 'shutdown' | 'error' | 'disconnected' | 'unknown';
export type ErrorKind = 'rpc' | 'http' | 'network' | 'timeout' | 'mixed-content' | 'closed' | 'invalid-url';
export class MoonrakerError extends Error {
 constructor(message: string, readonly kind: ErrorKind, readonly code?: number) { super(message); this.name = 'MoonrakerError'; }
}

// ---------- Response shapes (subset of the Moonraker 1.5 API) ----------
export type ServerInfo = { klippy_connected: boolean; klippy_state: KlippyState; components: string[]; failed_components: string[]; registered_directories: string[]; warnings: string[]; websocket_count?: number; moonraker_version: string; api_version: number[]; api_version_string: string };
export type PrinterInfo = { state: KlippyState; state_message: string; hostname: string; software_version: string; cpu_info?: string; klipper_path?: string; python_path?: string; log_file?: string; config_file?: string };
export type PrintState = 'standby' | 'printing' | 'paused' | 'complete' | 'cancelled' | 'error';
export type PrinterStatus = {
 print_stats?: { filename: string; total_duration: number; print_duration: number; filament_used: number; state: PrintState; message: string; info?: { total_layer: number | null; current_layer: number | null } };
 virtual_sdcard?: { file_path: string | null; progress: number; is_active: boolean; file_position: number; file_size?: number };
 display_status?: { progress: number; message: string | null };
 extruder?: { temperature: number; target: number; power: number; can_extrude?: boolean; pressure_advance?: number };
 heater_bed?: { temperature: number; target: number; power: number };
 toolhead?: { homed_axes: string; position: number[]; print_time?: number; estimated_print_time?: number; max_velocity?: number; axis_minimum?: number[]; axis_maximum?: number[] };
 idle_timeout?: { state: 'Idle' | 'Ready' | 'Printing'; printing_time: number; /** Seconds without a move until heaters and motors go off (newer Klipper). */ idle_timeout?: number };
 webhooks?: { state: KlippyState; state_message: string };
 [object: string]: Record<string, unknown> | undefined;
};
export type FileEntry = { path: string; modified: number; size: number; permissions: string };
export type DirectoryListing = { dirs: { dirname: string; modified: number; size: number; permissions: string }[]; files: (FileMetadata & { filename: string; modified: number; size: number; permissions: string })[]; disk_usage?: { total: number; used: number; free: number }; root_info?: { name: string; permissions: string } };
export type FileMetadata = { filename?: string; size?: number; modified?: number; uuid?: string; slicer?: string; slicer_version?: string; gcode_start_byte?: number; gcode_end_byte?: number; object_height?: number; estimated_time?: number; nozzle_diameter?: number; layer_height?: number; first_layer_height?: number; first_layer_extr_temp?: number; first_layer_bed_temp?: number; filament_name?: string; filament_type?: string; filament_total?: number; filament_weight_total?: number; layer_count?: number; thumbnails?: { width: number; height: number; size: number; relative_path: string }[]; print_start_time?: number | null; job_id?: string | null };
export type HistoryJob = { job_id: string; filename: string; status: 'completed' | 'cancelled' | 'error' | 'klippy_shutdown' | 'klippy_disconnect' | 'interrupted' | 'in_progress' | 'server_exit'; start_time: number; end_time: number | null; print_duration: number; total_duration: number; filament_used: number; metadata?: FileMetadata; exists?: boolean };
export type HistoryList = { count: number; jobs: HistoryJob[] };
export type QueuedJob = { filename: string; job_id: string; time_added: number; time_in_queue: number };
export type JobQueueStatus = { queued_jobs: QueuedJob[]; queue_state: 'ready' | 'loading' | 'starting' | 'paused' };
export type Webcam = { name: string; enabled?: boolean; service?: string; stream_url: string; snapshot_url: string; target_fps?: number; flip_horizontal?: boolean; flip_vertical?: boolean; rotation?: number; aspect_ratio?: string; uid?: string; location?: string };
export type TemperatureSeries = { temperatures?: number[]; targets?: number[]; powers?: number[]; speeds?: number[] };
export type TemperatureStore = Record<string, TemperatureSeries>;
export type UploadResult = { item: { path: string; root: string; modified?: number; size?: number; permissions?: string }; print_started?: boolean; print_queued?: boolean; action: string };
export type FileListChange = { action: string; item: { path: string; root: string; size?: number; modified?: number }; source_item?: { path: string; root: string } };

type Events = {
 state: [ConnectionState];
 transport: [Transport];
 /** Partial status diff and the Klipper eventtime. The merged state is `client.status`. */
 status: [PrinterStatus, number];
 klippy: [KlippyState, string];
 gcode_response: [string];
 filelist_changed: [FileListChange];
 job_queue_changed: [{ action: string; updated_queue: QueuedJob[] | null; queue_state: JobQueueStatus['queue_state'] }];
 history_changed: [{ action: string; job: HistoryJob }];
 /** Every notification, including the ones above (method, params). */
 notification: [string, unknown[]];
 error: [MoonrakerError];
};
type Handler<E extends keyof Events> = (...args: Events[E]) => void;

export type MoonrakerOptions = {
 baseUrl?: string;
 /** Injected for tests or non-browser runtimes; defaults to globals. Pass `null` to force the HTTP fallback. */
 WebSocket?: typeof WebSocket | null;
 fetch?: typeof fetch;
 reconnect?: boolean;
 requestTimeoutMs?: number;
 /** HTTP-fallback status polling interval. */
 pollIntervalMs?: number;
 subscribe?: Record<string, string[] | null>;
};

/** Accepts `mainsailos.local`, `http://mainsailos.local/`, `http://10.0.0.5:7125`. Returns origin + path without trailing slash. */
export function normalizeBaseUrl(input: string): string {
 const raw = input.trim();
 if (!raw) throw new MoonrakerError('Enter the printer address.', 'invalid-url');
 let url: URL;
 try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { throw new MoonrakerError(`"${raw}" is not a valid address.`, 'invalid-url'); }
 if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new MoonrakerError('Use an http:// or https:// address.', 'invalid-url');
 return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
export const websocketUrl = (base: string) => `${normalizeBaseUrl(base).replace(/^http/, 'ws')}/websocket`;
/** Resolve a URL Moonraker reports (e.g. webcam `/webcam/?action=stream`) against the printer address.
 * Root-relative paths stay under the base path, so they also work through the /moonraker proxy. */
export const resolveUrl = (base: string, url: string) => new URL(/^\/(?!\/)/.test(url) ? `.${url}` : url, `${normalizeBaseUrl(base)}/`).toString();
/** An https page cannot call an http printer (mixed content). */
export function mixedContent(base: string): boolean {
 return typeof location !== 'undefined' && location.protocol === 'https:' && normalizeBaseUrl(base).startsWith('http:');
}

type HttpRoute = [method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown];
const enc = encodeURIComponent, encPath = (p: string) => p.split('/').map(enc).join('/');
const qs = (p: Record<string, unknown> = {}) => Object.entries(p).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${enc(k)}=${enc(String(v))}`).join('&');
/** JSON-RPC method → Moonraker REST endpoint, for the HTTP fallback. */
const HTTP_ROUTES: Record<string, (p: any) => HttpRoute> = {
 'server.info': () => ['GET', '/server/info'],
 'printer.info': () => ['GET', '/printer/info'],
 'printer.objects.list': () => ['GET', '/printer/objects/list'],
 'printer.objects.query': p => ['POST', '/printer/objects/query', { objects: p.objects }],
 'server.files.list': p => ['GET', `/server/files/list?${qs({ root: p?.root ?? 'gcodes' })}`],
 'server.files.get_directory': p => ['GET', `/server/files/directory?${qs({ path: p.path, extended: !!p.extended })}`],
 'server.files.metadata': p => ['GET', `/server/files/metadata?${qs({ filename: p.filename })}`],
 'server.files.delete_file': p => ['DELETE', `/server/files/${encPath(p.path)}`],
 'server.history.list': p => ['GET', `/server/history/list?${qs(p)}`],
 'server.job_queue.status': () => ['GET', '/server/job_queue/status'],
 'server.job_queue.post_job': p => ['POST', '/server/job_queue/job', p],
 'server.job_queue.delete_job': p => ['DELETE', `/server/job_queue/job?${p.all ? 'all=true' : qs({ job_ids: (p.job_ids as string[]).join(',') })}`],
 'server.job_queue.start': () => ['POST', '/server/job_queue/start'],
 'server.job_queue.pause': () => ['POST', '/server/job_queue/pause'],
 'server.job_queue.jump': p => ['POST', `/server/job_queue/jump?${qs({ job_id: p.job_id })}`],
 'server.webcams.list': () => ['GET', '/server/webcams/list'],
 'server.database.get_item': p => ['GET', `/server/database/item?${qs({ namespace: p.namespace, key: p.key })}`],
 'server.database.post_item': p => ['POST', '/server/database/item', p],
 'server.temperature_store': p => ['GET', `/server/temperature_store?${qs({ include_monitors: !!p?.include_monitors })}`],
 'server.gcode_store': p => ['GET', `/server/gcode_store?${qs({ count: p?.count ?? 100 })}`],
 'printer.print.start': p => ['POST', '/printer/print/start', { filename: p.filename }],
 'printer.print.pause': () => ['POST', '/printer/print/pause'],
 'printer.print.resume': () => ['POST', '/printer/print/resume'],
 'printer.print.cancel': () => ['POST', '/printer/print/cancel'],
 'printer.emergency_stop': () => ['POST', '/printer/emergency_stop'],
 'printer.firmware_restart': () => ['POST', '/printer/firmware_restart'],
 'printer.restart': () => ['POST', '/printer/restart'],
 'printer.gcode.script': p => ['POST', '/printer/gcode/script', { script: p.script }],
};

type Pending = { resolve: (v: any) => void; reject: (e: MoonrakerError) => void; timer: ReturnType<typeof setTimeout> };

export class MoonrakerClient {
 readonly baseUrl: string;
 state: ConnectionState = 'idle';
 transport: Transport = null;
 klippy: KlippyState = 'unknown';
 klippyMessage = '';
 /** Merged subscription state. Replaced (not mutated) on every update, so it can back a React snapshot. */
 status: PrinterStatus = {};
 serverInfo?: ServerInfo;
 printerInfo?: PrinterInfo;
 lastError?: MoonrakerError;

 private ws: WebSocket | null = null;
 private pending = new Map<number, Pending>();
 private nextId = 1;
 private listeners = new Map<keyof Events, Set<(...args: any[]) => void>>();
 private wanted = false;
 private attempts = 0;
 private timers = new Set<ReturnType<typeof setTimeout>>();
 private pollTimer: ReturnType<typeof setInterval> | null = null;
 private klippyTimer: ReturnType<typeof setTimeout> | null = null;
 private subscription: Record<string, string[] | null>;
 private readonly WS: typeof WebSocket | null;
 private readonly fetcher: typeof fetch;
 private readonly opts: Required<Pick<MoonrakerOptions, 'reconnect' | 'requestTimeoutMs' | 'pollIntervalMs'>>;

 constructor(options: MoonrakerOptions = {}) {
  this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_PRINTER_URL);
  this.WS = options.WebSocket === null ? null : options.WebSocket ?? (typeof WebSocket !== 'undefined' ? WebSocket : null);
  this.fetcher = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  this.opts = { reconnect: options.reconnect ?? true, requestTimeoutMs: options.requestTimeoutMs ?? 15000, pollIntervalMs: options.pollIntervalMs ?? 1500 };
  this.subscription = { ...(options.subscribe ?? DEFAULT_SUBSCRIPTION) };
 }

 // ---------- Events ----------
 on<E extends keyof Events>(event: E, fn: Handler<E>): () => void {
  let set = this.listeners.get(event);
  if (!set) this.listeners.set(event, set = new Set());
  set.add(fn as (...args: any[]) => void);
  return () => { set.delete(fn as (...args: any[]) => void); };
 }
 private emit<E extends keyof Events>(event: E, ...args: Events[E]) { for (const fn of [...(this.listeners.get(event) ?? [])]) try { fn(...args); } catch (e) { console.error(e); } }
 private setState(s: ConnectionState) { if (this.state !== s) { this.state = s; this.emit('state', s); } }
 private setTransport(t: Transport) { if (this.transport !== t) { this.transport = t; this.emit('transport', t); } }
 private setKlippy(s: KlippyState, message = '') { if (this.klippy !== s || this.klippyMessage !== message) { this.klippy = s; this.klippyMessage = message; this.emit('klippy', s, message); } }
 private fail(e: MoonrakerError) { this.lastError = e; this.emit('error', e); return e; }
 private later(fn: () => void, ms: number) { const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms); this.timers.add(t); return t; }

 // ---------- Connection ----------
 /** Connect (websocket first, HTTP fallback). Resolves once the printer answered; keeps reconnecting afterwards until disconnect(). */
 async connect(): Promise<void> {
  if (mixedContent(this.baseUrl)) { this.setState('offline'); throw this.fail(new MoonrakerError('This page is served over https, so the browser blocks calls to an http printer. Run Slotly locally (npm run dev) or serve Moonraker over https.', 'mixed-content')); }
  this.wanted = true;
  this.setState(this.attempts ? 'reconnecting' : 'connecting');
  try {
   if (this.WS) {
    try { await this.openSocket(); this.attempts = 0; this.setTransport('websocket'); this.setState('connected'); void this.initKlippy(); return; }
    catch (e) { if (!this.wanted) throw e; }
   }
   this.serverInfo = await this.http<ServerInfo>('server.info');
   this.attempts = 0; this.setTransport('http'); this.setState('connected'); void this.initKlippy();
   if (this.WS) this.later(() => { if (this.wanted && this.transport === 'http') void this.upgrade(); }, 20000);
  } catch (e) {
   const err = e instanceof MoonrakerError ? e : new MoonrakerError(String((e as Error)?.message || e), 'network');
   this.fail(err);
   if (!this.wanted) { this.setState('closed'); throw err; }
   this.setState('offline');
   this.scheduleReconnect();
   throw err;
  }
 }
 /** Stop, close the socket, and cancel reconnects. */
 disconnect() {
  this.wanted = false;
  for (const t of this.timers) clearTimeout(t);
  this.timers.clear();
  this.stopPolling();
  if (this.klippyTimer) clearTimeout(this.klippyTimer);
  const ws = this.ws; this.ws = null;
  if (ws) { ws.onclose = null; ws.onerror = null; ws.onmessage = null; try { ws.close(); } catch { /* already closed */ } }
  this.rejectPending(new MoonrakerError('Disconnected.', 'closed'));
  this.setTransport(null);
  this.setState('closed');
 }
 private scheduleReconnect() {
  if (!this.opts.reconnect || !this.wanted) return;
  const delay = Math.min(15000, 1000 * 2 ** Math.min(this.attempts++, 4));
  this.later(() => { if (this.wanted && this.state !== 'connected') this.connect().catch(() => undefined); }, delay);
 }
 private async upgrade() {
  try { await this.openSocket(); this.stopPolling(); this.setTransport('websocket'); void this.initKlippy(); }
  catch { this.later(() => { if (this.wanted && this.transport === 'http') void this.upgrade(); }, 30000); }
 }
 private openSocket(): Promise<void> {
  return new Promise((resolve, reject) => {
   let ws: WebSocket;
   try { ws = new this.WS!(websocketUrl(this.baseUrl)); } catch (e) { reject(new MoonrakerError(`Cannot open websocket: ${(e as Error).message}`, 'network')); return; }
   let opened = false;
   const timer = setTimeout(() => { if (!opened) { try { ws.close(); } catch { /* ignore */ } reject(new MoonrakerError('The printer did not answer in time.', 'timeout')); } }, 8000);
   ws.onopen = () => { opened = true; clearTimeout(timer); this.ws = ws; resolve(); };
   ws.onerror = () => { if (!opened) { clearTimeout(timer); reject(new MoonrakerError(`Cannot reach ${this.baseUrl}. Check the address, that the printer is on, and that Moonraker allows this origin (cors_domains).`, 'network')); } };
   ws.onmessage = ev => this.onMessage(ev.data);
   ws.onclose = () => {
    clearTimeout(timer);
    if (this.ws !== ws) return;
    this.ws = null;
    this.rejectPending(new MoonrakerError('The connection to the printer closed.', 'closed'));
    if (!this.wanted) return;
    this.setTransport(null);
    this.setState('reconnecting');
    this.scheduleReconnect();
   };
  });
 }
 private rejectPending(e: MoonrakerError) { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(e); } this.pending.clear(); }
 private onMessage(data: unknown) {
  let msg: { id?: number; result?: unknown; error?: { code: number; message: string }; method?: string; params?: unknown[] };
  try { msg = JSON.parse(String(data)); } catch { return; }
  if (msg.id !== undefined) {
   const p = this.pending.get(msg.id); if (!p) return;
   this.pending.delete(msg.id); clearTimeout(p.timer);
   if (msg.error) p.reject(new MoonrakerError(errorText(msg.error.message), 'rpc', msg.error.code)); else p.resolve(msg.result);
   return;
  }
  if (msg.method) this.onNotification(msg.method, msg.params ?? []);
 }
 private onNotification(method: string, params: unknown[]) {
  this.emit('notification', method, params);
  switch (method) {
   case 'notify_status_update': this.mergeStatus(params[0] as PrinterStatus, Number(params[1]) || 0); break;
   case 'notify_gcode_response': this.emit('gcode_response', String(params[0] ?? '')); break;
   case 'notify_filelist_changed': this.emit('filelist_changed', params[0] as FileListChange); break;
   case 'notify_job_queue_changed': this.emit('job_queue_changed', params[0] as Events['job_queue_changed'][0]); break;
   case 'notify_history_changed': this.emit('history_changed', params[0] as Events['history_changed'][0]); break;
   case 'notify_klippy_ready': void this.initKlippy(); break;
   case 'notify_klippy_shutdown': this.setKlippy('shutdown', this.klippyMessage); void this.refreshKlippyMessage(); break;
   case 'notify_klippy_disconnected': this.setKlippy('disconnected', 'Klipper is not connected to Moonraker.'); this.watchKlippy(); break;
  }
 }
 private mergeStatus(diff: PrinterStatus, eventtime: number) {
  if (!diff || typeof diff !== 'object') return;
  const next: PrinterStatus = { ...this.status };
  for (const [k, v] of Object.entries(diff)) next[k] = { ...(this.status[k] ?? {}), ...(v ?? {}) };
  this.status = next;
  const webhooks = diff.webhooks;
  if (webhooks?.state) this.setKlippy(webhooks.state, webhooks.state_message ?? this.klippyMessage);
  this.emit('status', diff, eventtime);
 }
 /** Read server/printer info; subscribe once Klippy is ready, otherwise poll until it is. */
 private async initKlippy() {
  if (this.klippyTimer) { clearTimeout(this.klippyTimer); this.klippyTimer = null; }
  try {
   this.serverInfo = await this.call<ServerInfo>('server.info');
   if (this.serverInfo.klippy_state !== 'ready') { this.setKlippy(this.serverInfo.klippy_state || 'disconnected', this.serverInfo.klippy_connected ? 'Klipper is starting.' : 'Klipper is not connected to Moonraker.'); await this.refreshKlippyMessage(); this.watchKlippy(); return; }
   this.printerInfo = await this.call<PrinterInfo>('printer.info');
   this.setKlippy(this.printerInfo.state, this.printerInfo.state_message);
   if (this.printerInfo.state !== 'ready') { this.watchKlippy(); return; }
   await this.subscribe(this.subscription);
  } catch (e) {
   if (this.wanted && this.state === 'connected') { this.fail(e instanceof MoonrakerError ? e : new MoonrakerError(String(e), 'network')); this.watchKlippy(); }
  }
 }
 private async refreshKlippyMessage() {
  try { this.printerInfo = await this.call<PrinterInfo>('printer.info'); this.setKlippy(this.printerInfo.state, this.printerInfo.state_message); } catch { /* Klippy may be fully disconnected */ }
 }
 private watchKlippy() {
  if (this.klippyTimer || !this.wanted) return;
  this.klippyTimer = setTimeout(() => { this.klippyTimer = null; if (this.wanted && this.state === 'connected' && this.klippy !== 'ready') void this.initKlippy(); }, 2000);
 }

 // ---------- Calls ----------
 /** JSON-RPC over the socket when open, otherwise the REST fallback. */
 call<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs = this.opts.requestTimeoutMs): Promise<T> {
  const ws = this.ws;
  if (ws && ws.readyState === 1) {
   const id = this.nextId++;
   return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { this.pending.delete(id); reject(new MoonrakerError(`${method} timed out.`, 'timeout')); }, timeoutMs);
    this.pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ jsonrpc: '2.0', method, params: params ?? {}, id }));
   });
  }
  return this.http<T>(method, params, timeoutMs);
 }
 private async http<T>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> {
  const route = HTTP_ROUTES[method];
  if (!route) throw new MoonrakerError(`${method} needs the websocket connection.`, 'closed');
  const [verb, path, body] = route(params ?? {});
  return this.request<T>(verb, path, body, timeoutMs);
 }
 private async request<T>(verb: string, path: string, body?: unknown, timeoutMs = this.opts.requestTimeoutMs): Promise<T> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timer = timeoutMs ? setTimeout(() => ctrl?.abort(), timeoutMs) : undefined;
  let res: Response;
  try {
   res = await this.fetcher(`${this.baseUrl}${path}`, { method: verb, signal: ctrl?.signal, headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (e) {
   throw (e as Error)?.name === 'AbortError' ? new MoonrakerError(`${verb} ${path} timed out.`, 'timeout') : new MoonrakerError(`Cannot reach ${this.baseUrl}. Check the address, that the printer is on, and that Moonraker allows this origin (cors_domains).`, 'network');
  } finally { if (timer) clearTimeout(timer); }
  return unwrap<T>(res);
 }
 /** Status polling for the HTTP fallback (same `status` events as the socket). */
 private startPolling() {
  this.stopPolling();
  const tick = async () => { if (this.transport !== 'http' || !this.wanted) return; try { const r = await this.query(this.subscription); this.mergeStatus(r.status, r.eventtime); } catch (e) { this.fail(e as MoonrakerError); } };
  this.pollTimer = setInterval(() => void tick(), this.opts.pollIntervalMs);
 }
 private stopPolling() { if (this.pollTimer) clearInterval(this.pollTimer); this.pollTimer = null; }

 // ---------- Read methods ----------
 getServerInfo() { return this.call<ServerInfo>('server.info'); }
 getPrinterInfo() { return this.call<PrinterInfo>('printer.info'); }
 listObjects() { return this.call<{ objects: string[] }>('printer.objects.list').then(r => r.objects); }
 query(objects: Record<string, string[] | null>) { return this.call<{ eventtime: number; status: PrinterStatus }>('printer.objects.query', { objects }); }
 /** Subscribe (websocket) or start polling (HTTP). Merges the initial state and resolves with it. */
 async subscribe(objects: Record<string, string[] | null> = this.subscription): Promise<PrinterStatus> {
  this.subscription = { ...objects };
  if (this.transport === 'websocket' || (this.ws && this.ws.readyState === 1)) {
   const r = await this.call<{ eventtime: number; status: PrinterStatus }>('printer.objects.subscribe', { objects });
   this.mergeStatus(r.status, r.eventtime);
  } else {
   const r = await this.query(objects); this.mergeStatus(r.status, r.eventtime); this.startPolling();
  }
  return this.status;
 }
 /** Follow more objects on top of the current ones. */
 watch(objects: Record<string, string[] | null>) { return this.subscribe({ ...this.subscription, ...objects }); }
 listFiles(root = 'gcodes') { return this.call<FileEntry[]>('server.files.list', { root }); }
 /** Files under gcodes/slotly (Slotly uploads), with metadata. Missing folder → empty listing. */
 async listSlotlyFiles(): Promise<DirectoryListing> {
  try { return await this.call<DirectoryListing>('server.files.get_directory', { path: `gcodes/${SLOTLY_DIR}`, extended: true }); }
  catch (e) { if (e instanceof MoonrakerError && (e.code === 404 || /not exist|not found/i.test(e.message))) return { dirs: [], files: [] }; throw e; }
 }
 getDirectory(path: string, extended = true) { return this.call<DirectoryListing>('server.files.get_directory', { path, extended }); }
 /** `filename` is relative to the gcodes root, e.g. `slotly/slotly-plate-01_….gcode`. */
 fileMetadata(filename: string) { return this.call<FileMetadata>('server.files.metadata', { filename }); }
 history(params: { limit?: number; start?: number; order?: 'asc' | 'desc'; since?: number; before?: number } = { limit: 20, order: 'desc' }) { return this.call<HistoryList>('server.history.list', params); }
 jobQueue() { return this.call<JobQueueStatus>('server.job_queue.status'); }
 webcams() { return this.call<{ webcams: Webcam[] }>('server.webcams.list').then(r => r.webcams.map(w => ({ ...w, stream_url: resolveUrl(this.baseUrl, w.stream_url), snapshot_url: resolveUrl(this.baseUrl, w.snapshot_url) }))); }
 /** Last ~20 min of temperatures (1 sample/s) per sensor, for charts. */
 temperatureStore(includeMonitors = false) { return this.call<TemperatureStore>('server.temperature_store', { include_monitors: includeMonitors }); }
 gcodeStore(count = 100) { return this.call<{ gcode_store: { message: string; time: number; type: 'command' | 'response' }[] }>('server.gcode_store', { count }); }
 /** A value Slotly keeps in Moonraker's database, so every device sees the same (null = never written). */
 async dbGet<T>(key: string): Promise<T | null> {
  try { return (await this.call<{ value: T }>('server.database.get_item', { namespace: SLOTLY_DIR, key })).value; }
  catch (e) { if (e instanceof MoonrakerError && (e.code === 404 || /not found/i.test(e.message))) return null; throw e; }
 }
 dbSet(key: string, value: unknown) { return this.call('server.database.post_item', { namespace: SLOTLY_DIR, key, value }); }
 /** Absolute URL to download a file from the gcodes root. */
 fileUrl(path: string, root = 'gcodes') { return `${this.baseUrl}/server/files/${encPath(root)}/${encPath(path)}`; }
 resolve(url: string) { return resolveUrl(this.baseUrl, url); }

 // ---------- Write methods: physical effects; confirm in the UI first ----------
 /** Upload G-code to gcodes/<path>. Optionally starts the print right away (`print: true`). */
 async upload(data: Blob | ArrayBuffer | Uint8Array | string, filename: string, opts: { path?: string; root?: string; print?: boolean; onProgress?: (fraction: number) => void } = {}): Promise<UploadResult> {
  const blob = data instanceof Blob ? data : new Blob([typeof data === 'string' ? data : new Uint8Array(data instanceof Uint8Array ? data : new Uint8Array(data))], { type: 'text/x-gcode' });
  const form = new FormData();
  form.append('root', opts.root ?? 'gcodes');
  form.append('path', opts.path ?? SLOTLY_DIR);
  if (opts.print) form.append('print', 'true');
  form.append('file', blob, filename);
  const url = `${this.baseUrl}/server/files/upload`;
  if (opts.onProgress && typeof XMLHttpRequest !== 'undefined') {
   return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = e => e.lengthComputable && opts.onProgress!(e.loaded / e.total);
    xhr.onload = () => { try { const body = JSON.parse(xhr.responseText || '{}'); xhr.status < 300 ? resolve(body.result ?? body) : reject(new MoonrakerError(errorText(body?.error?.message) || `Upload failed (${xhr.status}).`, 'http', xhr.status)); } catch { reject(new MoonrakerError(`Upload failed (${xhr.status}).`, 'http', xhr.status)); } };
    xhr.onerror = () => reject(new MoonrakerError(`Cannot reach ${this.baseUrl} to upload.`, 'network'));
    xhr.send(form);
   });
  }
  let res: Response;
  try { res = await this.fetcher(url, { method: 'POST', body: form }); } catch { throw new MoonrakerError(`Cannot reach ${this.baseUrl} to upload.`, 'network'); }
  const result = await unwrap<UploadResult>(res);
  opts.onProgress?.(1);
  return result;
 }
 /** `filename` relative to the gcodes root, e.g. `slotly/plate.gcode`. */
 startPrint(filename: string) { return this.call<string>('printer.print.start', { filename }); }
 pausePrint() { return this.call<string>('printer.print.pause'); }
 resumePrint() { return this.call<string>('printer.print.resume'); }
 cancelPrint() { return this.call<string>('printer.print.cancel'); }
 emergencyStop() { return this.call<string>('printer.emergency_stop'); }
 firmwareRestart() { return this.call<string>('printer.firmware_restart'); }
 /** Run G-code (console, temperature presets). Resolves when Klipper finished executing it. */
 gcode(script: string, timeoutMs?: number) { return this.call<string>('printer.gcode.script', { script }, timeoutMs); }
 setTemperatures(t: { extruder?: number; bed?: number }) {
  const lines = [t.extruder !== undefined ? `SET_HEATER_TEMPERATURE HEATER=extruder TARGET=${Math.round(t.extruder)}` : '', t.bed !== undefined ? `SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=${Math.round(t.bed)}` : ''].filter(Boolean);
  return this.gcode(lines.join('\n'));
 }
 cooldown() { return this.gcode('TURN_OFF_HEATERS'); }
 /** `path` includes the root, e.g. `gcodes/slotly/plate.gcode`. */
 deleteFile(path: string) { return this.call<{ item: FileEntry; action: string }>('server.files.delete_file', { path }); }
 queueJobs(filenames: string[], reset = false) { return this.call<JobQueueStatus>('server.job_queue.post_job', { filenames, reset }); }
 deleteJobs(jobIds: string[] | 'all') { return this.call<JobQueueStatus>('server.job_queue.delete_job', jobIds === 'all' ? { all: true } : { job_ids: jobIds }); }
 startQueue() { return this.call<JobQueueStatus>('server.job_queue.start'); }
 pauseQueue() { return this.call<JobQueueStatus>('server.job_queue.pause'); }
 /** Move a queued job to the front. */
 jumpJob(jobId: string) { return this.call<JobQueueStatus>('server.job_queue.jump', { job_id: jobId }); }
}

async function unwrap<T>(res: Response): Promise<T> {
 let body: any = null;
 try { body = await res.json(); } catch { /* not JSON */ }
 if (!res.ok || body?.error) throw new MoonrakerError(errorText(body?.error?.message) || `${res.status} ${res.statusText}`, 'http', body?.error?.code ?? res.status);
 return (body && 'result' in body ? body.result : body) as T;
}
/** Moonraker sometimes nests Klipper errors as JSON strings. */
function errorText(message: unknown): string {
 if (typeof message !== 'string') return message ? String((message as { message?: string }).message ?? message) : '';
 try { const parsed = JSON.parse(message.replace(/'/g, '"')); return parsed?.message ?? message; } catch { return message; }
}
