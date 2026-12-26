/**
 * Pure helpers behind the Slicing inspector: profile base values, override normalization ("changed from
 * profile"), advanced key = value checks and display formatting. Unit-tested in settings.test.ts.
 */
import { OVERRIDES, advancedValueError, isAdvancedKey } from '../../server/profiles';

export type OverrideValue = number | string | boolean;
export type Overrides = Record<string, OverrideValue>;
/** Profile/filament INI values as strings (ProfileInfo.defaults, FilamentInfo.defaults). */
export type BaseValues = Record<string, string>;

export const LAYER_PRESETS = [0.12, 0.16, 0.2, 0.28] as const;
export const FILL_LABELS: Record<string, string> = { rectilinear: 'Rectilinear', alignedrectilinear: 'Aligned rectilinear', grid: 'Grid', triangles: 'Triangles', stars: 'Stars', cubic: 'Cubic', line: 'Line', concentric: 'Concentric', honeycomb: 'Honeycomb', '3dhoneycomb': '3D honeycomb', gyroid: 'Gyroid', hilbertcurve: 'Hilbert curve', archimedeanchords: 'Archimedean chords', octagramspiral: 'Octagram spiral', adaptivecubic: 'Adaptive cubic', supportcubic: 'Support cubic', lightning: 'Lightning', crosshatch: 'Cross hatch' };
export const SEAM_LABELS: Record<string, string> = { random: 'Random', nearest: 'Nearest', aligned: 'Aligned', rear: 'Rear' };

/** The values overrides apply to: the profile's, with the selected filament preset's on top (as the bridge merges them). */
export const baseValues = (profile?: { defaults: BaseValues } | null, filament?: { defaults: BaseValues } | null): BaseValues => ({ ...(profile?.defaults || {}), ...(filament?.defaults || {}) });

/** INI text → typed value for an override key (`10%` → 10, `1` → true for booleans). */
export function fromIni(key: string, raw: string | undefined): OverrideValue | undefined {
 const spec = OVERRIDES[key];
 if (!spec || raw === undefined) return undefined;
 const v = raw.trim().replace(/^"|"$/g, '');
 if (spec.kind === 'bool') return v === '1' || v === 'true';
 if (spec.kind === 'enum') return v;
 const n = Number(v.replace(/%$/, ''));
 return Number.isFinite(n) ? n : undefined;
}
export const sameValue = (a: OverrideValue | undefined, b: OverrideValue | undefined) => typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-9 : a === b;

/** Override if set, else the base value. */
export const effectiveValue = (key: string, overrides: Overrides, base: BaseValues): OverrideValue | undefined => overrides[key] ?? fromIni(key, base[key]);

/** Clamp/round a number to an override's bounds. */
export function clampOverride(key: string, n: number): number {
 const spec = OVERRIDES[key];
 if (!spec || !('min' in spec)) return n;
 const v = Math.min(spec.max, Math.max(spec.min, n));
 return spec.kind === 'int' ? Math.round(v) : Number(v.toFixed(4));
}
/** What to store for a new value: undefined (= follow the profile) when it equals the base value. */
export function normalizeOverride(key: string, value: OverrideValue | undefined, base: BaseValues): OverrideValue | undefined {
 if (value === undefined || (typeof value === 'number' && !Number.isFinite(value))) return undefined;
 const v = typeof value === 'number' ? clampOverride(key, value) : value;
 return sameValue(v, fromIni(key, base[key])) ? undefined : v;
}
/** Override keys whose value differs from the base. */
export const changedKeys = (overrides: Overrides, base: BaseValues) => Object.keys(overrides).filter(k => k in OVERRIDES && overrides[k] !== undefined && !sameValue(overrides[k], fromIni(k, base[k])));

/**
 * Client-side check of advanced `key = value` rows (the bridge validates again against the full profile).
 * `allowed` = keys the selected profile accepts (ProfileInfo.settings). Returns one message or null per row.
 */
export function checkAdvanced(rows: [string, string][], allowed?: Record<string, string> | null): (string | null)[] {
 const seen = new Set<string>();
 return rows.map(([rawKey, rawValue]) => {
  const key = rawKey.trim(), value = rawValue.trim();
  if (!key) return value ? 'Enter a setting name.' : null;
  if (!/^[a-z0-9_]+$/.test(key)) return 'Use a PrusaSlicer setting name, e.g. infill_speed.';
  if (key in OVERRIDES) return 'Use the control above for this setting.';
  if (!isAdvancedKey(key)) return `${key} cannot be changed from Slotly. Speeds, cooling, infill, walls, supports and retraction can.`;
  if (allowed && !(key in allowed)) return `${key} is not a setting in this profile.`;
  if (seen.has(key)) return 'Duplicate setting.';
  seen.add(key);
  return advancedValueError(key, value);
 });
}

// ---------- Formatting ----------
/** 14105 → "3h 55m"; 2525 → "42m 5s"; 35 → "35s"; 90000 → "1d 1h". */
export function formatDuration(seconds: number | undefined): string {
 if (!Number.isFinite(seconds) || seconds! < 0) return '—';
 const s = Math.round(seconds!), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
 if (d) return `${d}d ${h}h`;
 if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
 if (m) return `${m}m ${String(r).padStart(2, '0')}s`;
 return `${r}s`;
}
export const formatGrams = (g: number | undefined) => Number.isFinite(g) ? `${g! >= 100 ? Math.round(g!).toLocaleString('en-US') : g!.toFixed(1)} g` : '—';
export const formatMeters = (mm: number | undefined) => Number.isFinite(mm) ? `${(mm! / 1000).toFixed(mm! >= 100_000 ? 1 : 2)} m` : '—';
export const formatCost = (cost: number | undefined) => Number.isFinite(cost) && cost! > 0 ? cost!.toFixed(2) : null;
/** "0.2" for 0.2, "0.28" for 0.28 (no trailing zeros, at most 3 decimals). */
export const formatMm = (n: number | undefined) => Number.isFinite(n) ? String(Number(n!.toFixed(3))) : '—';
