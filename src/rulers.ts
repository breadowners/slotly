/** Graduated rules: true positions for the slider scales, and the millimeter rulers along the Top view. */
export type Tick = { at: number; tier: 0 | 1 | 2 };
/** The finest 1-2-5 graduation whose marks stay `gap` px apart when min..max is drawn `px` wide, with half and full marks like a steel rule. */
export function graduations(min: number, max: number, px: number, gap = 5): Tick[] {
 const range = max - min; if (!(range > 0) || !(px > 0) || !Number.isFinite(range)) return [];
 const raw = range / px * gap, p = 10 ** Math.floor(Math.log10(raw)), m = [1, 2, 5, 10].find(k => k * p >= raw * (1 - 1e-9))!, step = m * p;
 // 1 → half at 5, full at 10 · 2 → full at 10 · 5 → half at 10, full at 50 (counted in steps).
 const [half, full] = m === 2 ? [5, 5] : m === 5 ? [2, 10] : [5, 10], out: Tick[] = [];
 for (let i = Math.ceil(min / step - 1e-6); i * step <= max + step * 1e-6; i++) out.push({ at: Number((i * step).toPrecision(12)), tier: i % full === 0 ? 2 : i % half === 0 ? 1 : 0 });
 return out;
}

const SIZE = 20, HEIGHT = [4, 7, 11];
export type RulerView = { /** Canvas px of the drawer's edges. */ x0: number; x1: number; y0: number; y1: number; /** Drawer inside, mm. */ width: number; length: number; pointer?: { x: number; y: number } };
/** Rulers along the top and left edges, zero at the drawer's front left corner; the drawer itself is the heavy part. */
export function drawRulers(canvas: HTMLCanvasElement, v: RulerView, color: { ink: string; faint: string; rule: string; paper: string; accent: string }) {
 const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(devicePixelRatio, 2), c = canvas.getContext('2d'); if (!c || !w || !h) return;
 if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
 c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
 c.fillStyle = color.paper; c.fillRect(0, 0, w, SIZE); c.fillRect(0, 0, SIZE, h);
 c.fillStyle = color.rule; c.fillRect(0, SIZE, w, 1); c.fillRect(SIZE, 0, 1, h);
 c.font = '11px "Slotly One", "Routed Gothic", "Helvetica Neue", Helvetica, sans-serif'; c.textBaseline = 'top';
 const kx = (v.x1 - v.x0) / v.width, ky = (v.y1 - v.y0) / v.length, X = (n: number) => v.x0 + n * kx, Y = (n: number) => v.y0 + n * ky;
 const gx = graduations(-v.x0 / kx, (w - v.x0) / kx, w, 6), gy = graduations((h - v.y0) / ky, -v.y0 / ky, h, 6);
 for (const t of gx) { const x = Math.round(X(t.at)); if (x <= SIZE) continue; c.fillStyle = t.tier ? color.ink : color.faint; c.fillRect(x, SIZE - HEIGHT[t.tier], 1, HEIGHT[t.tier]); if (t.tier === 2) { c.fillStyle = color.ink; c.fillText(String(t.at), x + 3, 3); } }
 for (const t of gy) {
  const y = Math.round(Y(t.at)); if (y <= SIZE) continue;
  c.fillStyle = t.tier ? color.ink : color.faint; c.fillRect(SIZE - HEIGHT[t.tier], y, HEIGHT[t.tier], 1);
  if (t.tier === 2) { c.save(); c.translate(3, y - 3); c.rotate(-Math.PI / 2); c.fillStyle = color.ink; c.fillText(String(t.at), 0, 0); c.restore(); }
 }
 c.fillStyle = color.ink; c.fillRect(Math.max(SIZE, v.x0), SIZE - 2, v.x1 - Math.max(SIZE, v.x0), 3); c.fillRect(SIZE - 2, Math.max(SIZE, v.y1), 3, v.y0 - Math.max(SIZE, v.y1));
 if (v.pointer) { c.fillStyle = color.accent; if (v.pointer.x > SIZE) c.fillRect(Math.round(v.pointer.x), 0, 1, SIZE); if (v.pointer.y > SIZE) c.fillRect(0, Math.round(v.pointer.y), SIZE, 1); }
 c.fillStyle = color.paper; c.fillRect(0, 0, SIZE, SIZE); c.fillStyle = color.faint; c.fillText('mm', 2, 5);
}
