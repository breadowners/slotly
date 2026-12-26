/** Types for tools/mock-moonraker.mjs (used by the client tests). */
export type MockOptions = { port?: number; host?: string; speed?: number; tickMs?: number; printSeconds?: number; quiet?: boolean; /** printer/slotly-filament.cfg is installed. */ filamentMacros?: boolean; runoutSensor?: boolean };
export type MockPrinter = {
 url: string;
 port: number;
 state: { klippy: string; objects: Record<string, Record<string, unknown>>; files: Map<string, { size: number; modified: number; data: Uint8Array; metadata: Record<string, unknown> }>; history: Record<string, unknown>[]; queue: { filename: string; job_id: string }[]; queueState: string; database: Record<string, Record<string, unknown>> };
 flush(): void;
 dropConnections(): void;
 close(): Promise<void>;
};
export function startMockMoonraker(options?: MockOptions): Promise<MockPrinter>;
export function gcodeMetadata(text: string, filename: string, size: number, modified: number): Record<string, unknown>;
