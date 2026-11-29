import * as THREE from 'three';
import { connectedTrayGeometry, connectionErrors, gridErrors, moduleGrid, type Connection } from './connections';
import { BED_MARGIN, defaultPrinter, maxTileFor, printerErrors, type Printer } from './printers';

export type Settings = {
  width: number; length: number; drawerHeight: number; height: number;
  wall: number; base: number; clearance: number; gap: number; maxTile: number;
  /** Outward lean of the drawer-facing (perimeter) walls, degrees from vertical. The top edge stays put; the base steps in by height·tan(flare). Absent = 0. */
  flare?: number;
  columnWidths?: number[]; rowLengths?: number[];
};
/** xs/ys: sorted divider centers as fractions (0..1) of the module width/length (columns−1 / rows−1 values); absent = even spacing. `split` is the legacy 2-column percentage. */
export type Layout = { columns: number; rows: number; split?: number; xs?: number[]; ys?: number[] };
export type Tile = { id: string; index: number; row: number; column: number; x: number; y: number; width: number; length: number; layout: Layout; edges?: {left:boolean;right:boolean;front:boolean;back:boolean} };
export type Axis = 'x' | 'y';
export type Side = 'left' | 'right' | 'front' | 'back';
export const defaults: Settings = { width: 480, length: 400, drawerHeight: 80, height: 45, wall: 1.6, base: 1.2, clearance: 2, gap: 0.6, maxTile: 210, flare: 0 };
export const defaultLayout: Layout = { columns: 1, rows: 2 };
/** FDM overhang limit: an outward-leaning wall overhangs by its lean angle. */
export const MAX_FLARE = 45;
const REQUIRED = ['width', 'length', 'drawerHeight', 'height', 'wall', 'base', 'clearance', 'gap', 'maxTile'] as const;
export function validate(s: Settings, printer: Printer = defaultPrinter): string[] {
  const errors: string[] = [];
  if (!s || typeof s !== 'object' || REQUIRED.some(k => !Number.isFinite(s[k]))) return ['Enter a valid number in every field.'];
  const printerIssues = printerErrors(printer);
  if (printerIssues.length) return printerIssues;
  const tileLimit = maxTileFor(printer), heightLimit = Math.min(s.drawerHeight - 1, printer.height);
  if (s.width - 2 * s.clearance < 20 || s.length - 2 * s.clearance < 20) errors.push('Allow at least 20 mm of usable space in each direction after edge clearance.');
  if (s.drawerHeight < 6) errors.push('Drawer height must be at least 6 mm.');
  if (s.height < 5) errors.push('Organizer height must be at least 5 mm.');
  else if (s.height > heightLimit) errors.push(printer.height < s.drawerHeight - 1
    ? `Organizer height is limited by your ${printer.name}'s ${printer.height} mm build height. Your drawer would allow ${mmText(s.drawerHeight - 1)} mm.`
    : `Organizer height must fit your drawer (≤ ${mmText(s.drawerHeight - 1)} mm) and your ${printer.name}'s ${printer.height} mm build height.`);
  if (s.wall < 0.8) errors.push('Walls need at least 0.8 mm (two perimeters).');
  if (s.base < 0.6 || s.base >= s.height) errors.push('Base thickness must be at least 0.6 mm and below the organizer height.');
  if (s.clearance < 0 || s.gap < 0) errors.push('Edge clearance and module gap cannot be negative.');
  if (s.flare !== undefined && !(Number.isFinite(s.flare) && s.flare >= 0 && s.flare <= MAX_FLARE)) errors.push(`Wall flare must be 0–${MAX_FLARE}°. A steeper outward lean overhangs past the ${MAX_FLARE}° an FDM printer can print without supports.`);
  if (s.maxTile < 20 || s.maxTile > tileLimit + 1e-9) errors.push(`Maximum tile size must be 20–${mmText(tileLimit)} mm to fit your ${printer.name}'s ${printer.width} × ${printer.length} mm bed with a ${BED_MARGIN} mm margin.`);
  // Loose bound here; connectionErrors checks each module footprint against the per-axis bed limits.
  for(const [values,total] of [[s.columnWidths,s.width],[s.rowLengths,s.length]] as const){
    if(values!==undefined&&(!Array.isArray(values)||values.some(v=>!Number.isFinite(v)||v<20||v>Math.min(s.maxTile,tileLimit)+1e-9)||Math.abs(values.reduce((a,b)=>a+b,0)+(values.length-1)*s.gap+2*s.clearance-total)>0.01)) errors.push(`Custom module sizes must fill the drawer and stay within your ${printer.name}'s print limit.`);
  }
  return errors.length ? errors : gridErrors(s, undefined, printer);
}
const mmText = (n: number) => Number(n.toFixed(1)).toString();
export function makeTiles(s: Settings, layouts: Record<string, Layout> = {}, connection?:Connection, printer: Printer = defaultPrinter): Tile[] {
  if (validate(s, printer).length || connection && connectionErrors(s,connection,[],printer).length) return [];
  const {columns: cols, rows, width: tw, length: tl} = moduleGrid(s, connection, printer);
  const widths=s.columnWidths?.length===cols?s.columnWidths:Array(cols).fill(tw) as number[];
  const lengths=s.rowLengths?.length===rows?s.rowLengths:Array(rows).fill(tl) as number[];
  return Array.from({length: rows * cols}, (_, i) => {
    const row = Math.floor(i / cols), column = i % cols, id = `${row}-${column}`;
    const layout = layouts[id] ? normalizeLayout(layouts[id]) : { columns: i === 1 || i === 5 ? 2 : 1, rows: i === 2 ? 1 : i === 4 ? 3 : 2, split: 50 };
    return { id, index: i, row, column, edges:{left:column>0,right:column<cols-1,front:row>0,back:row<rows-1}, width: widths[column], length: lengths[row], x: s.clearance + widths.slice(0,column).reduce((a,b)=>a+b,0) + column*s.gap, y: s.clearance + lengths.slice(0,row).reduce((a,b)=>a+b,0) + row*s.gap, layout };
  });
}

// ── Divider positions ──
const key = (axis: Axis) => axis === 'x' ? 'xs' : 'ys';
const dividerCount = (l: Layout, axis: Axis) => (axis === 'x' ? l.columns : l.rows) - 1;
export const evenFractions = (n: number) => Array.from({length: Math.max(0, n)}, (_, i) => (i + 1) / (n + 1));
/** Finite, strictly increasing, inside (0,1), and n long. */
export const fractionsValid = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((f, i) => Number.isFinite(f) && f > 0 && f < 1 && (i === 0 || f > v[i - 1]));
/** Divider centers as fractions of the module size: custom xs/ys, else the legacy 2-column split, else even spacing. */
export function dividerFractions(l: Layout, axis: Axis): number[] {
  const n = dividerCount(l, axis), custom = l[key(axis)];
  if (fractionsValid(custom, n)) return custom;
  return axis === 'x' && n === 1 && Number.isFinite(l.split) && l.split! > 0 && l.split! < 100 ? [l.split! / 100] : evenFractions(n);
}
/** Divider centers in mm along the module width ('x') or length ('y'). */
export const dividerPositions = (tile: Tile, axis: Axis) => dividerFractions(tile.layout, axis).map(f => f * (axis === 'x' ? tile.width : tile.length));
/** Drops custom positions that do not match the division count (or are malformed) and the legacy split once custom xs exist. */
export function normalizeLayout(l: Layout): Layout {
  const next = {...l};
  for (const axis of ['x', 'y'] as const) if (next[key(axis)] !== undefined && !fractionsValid(next[key(axis)], dividerCount(next, axis))) delete next[key(axis)];
  if (next.xs) delete next.split;
  return next;
}
/** Sets the columns ('x') or rows ('y'); that axis's dividers return to even spacing. */
export function withDivisions(l: Layout, axis: Axis, count: number): Layout {
  const next: Layout = {...l, [axis === 'x' ? 'columns' : 'rows']: count};
  delete next[key(axis)];
  if (axis === 'x') delete next.split;
  return next;
}
/** Moves one divider to `fraction` of the module size, kept strictly between its neighbors. Use clampDivider first for the physical limit. */
export function withDivider(l: Layout, axis: Axis, index: number, fraction: number): Layout {
  const f = [...dividerFractions(l, axis)];
  if (!Number.isInteger(index) || index < 0 || index >= f.length || !Number.isFinite(fraction)) return l;
  const lo = index ? f[index - 1] : 0, hi = index < f.length - 1 ? f[index + 1] : 1, eps = 1e-6;
  f[index] = Math.min(hi - eps, Math.max(lo + eps, fraction));
  const next: Layout = {...l, [key(axis)]: f};
  if (axis === 'x') delete next.split;
  return next;
}
/** Smallest compartment span (center to center, outer face to center) that keeps a printable opening. Physical, not a cap. */
export const minSpan = (s: Settings) => 2 * s.wall + 2;
/** Extra span a compartment beside a leaning wall needs: the wider top of the wall plus the base inset. */
const leanAllowance = (f: Flare, s: Settings, side: Side) => f.lean[side] ? f.wall(side) - s.wall + f.inset : 0;
const axisSides = (axis: Axis) => axis === 'x' ? ['left', 'right'] as const : ['front', 'back'] as const;
/** Allowed fraction range [min, max] for one divider so both neighboring compartments keep the physical minimum (flare included). min > max means no position fits. */
export function dividerRange(tile: Tile, s: Settings, axis: Axis, index: number): [number, number] {
  const size = axis === 'x' ? tile.width : tile.length, f = flareOf(tile, s), [lo, hi] = axisSides(axis), c = dividerPositions(tile, axis), m = minSpan(s);
  const left = index ? c[index - 1] : 0, right = index < c.length - 1 ? c[index + 1] : size;
  return [(left + m + (index === 0 ? leanAllowance(f, s, lo) : 0)) / size, (right - m - (index === c.length - 1 ? leanAllowance(f, s, hi) : 0)) / size];
}
export function clampDivider(tile: Tile, s: Settings, axis: Axis, index: number, fraction: number): number {
  const [min, max] = dividerRange(tile, s, axis, index);
  return Math.min(max, Math.max(min, fraction));
}

// ── Perimeter flare ──
export type Flare = { inset: number; lean: Record<Side, boolean>; wall: (side: Side) => number };
/** Which sides of a module lean (drawer-facing edges when flare > 0), the base inset height·tanθ, and each wall's horizontal top thickness (wall/cosθ keeps the true thickness = wall). */
export function flareOf(tile: Tile, s: Settings): Flare {
  const deg = Number.isFinite(s.flare) ? Math.min(MAX_FLARE, Math.max(0, s.flare!)) : 0, r = deg * Math.PI / 180, on = deg > 0, e = tile.edges;
  const lean = { left: on && !e?.left, right: on && !e?.right, front: on && !e?.front, back: on && !e?.back }, thick = s.wall / Math.cos(r);
  return { inset: on ? s.height * Math.tan(r) : 0, lean, wall: side => lean[side] ? thick : s.wall };
}
export const isFlared = (f: Flare) => f.inset > 0 && Object.values(f.lean).some(Boolean);
export type Warp = (x: number, y: number, z: number) => [number, number];
/** Vertex map for leaning walls: points within a leaning wall's top thickness move inward by (height − z)·tanθ; all else stays. Undefined when nothing leans. */
export function flareWarp(tile: Tile, s: Settings): Warp | undefined {
  const f = flareOf(tile, s);
  if (!isFlared(f)) return;
  const tan = f.inset / s.height, tol = 1e-6;
  const along = (size: number, lo: Side, hi: Side) => (v: number, a: number) => v + (f.lean[lo] && v <= f.wall(lo) + tol ? a : 0) - (f.lean[hi] && v >= size - f.wall(hi) - tol ? a : 0);
  const fx = along(tile.width, 'left', 'right'), fy = along(tile.length, 'front', 'back');
  return (x, y, z) => { const a = (s.height - z) * tan; return [fx(x, a), fy(y, a)]; };
}
/** The warp must keep every coordinate in order at z = 0 (largest lean), or the mesh would fold. layoutIssue/connectionErrors rule this out first. */
export function checkWarp(warp: Warp, xs: number[], ys: number[]) {
  for (const [values, k] of [[xs, 0], [ys, 1]] as const) {
    const sorted = [...values].sort((a, b) => a - b).filter((v, i, a) => i === 0 || v - a[i - 1] > 1e-7), mapped = sorted.map(v => warp(v, v, 0)[k]);
    for (let i = 1; i < sorted.length; i++) if (mapped[i] - mapped[i - 1] < Math.min(sorted[i] - sorted[i - 1], 1e-4)) throw new Error('The wall flare would fold into a divider or joint.');
  }
}

/** Physical fit of one module's compartments (a flared wall must leave each compartment beside it its minimum floor); undefined when it fits. */
export function layoutIssue(tile: Tile, s: Settings): string | undefined {
  const f = flareOf(tile, s), m = minSpan(s);
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? tile.width : tile.length, [lo, hi] = axisSides(axis);
    // Average span first (arithmetic): an impossible count is rejected before any divider array is built.
    if (size / (axis === 'x' ? tile.layout.columns : tile.layout.rows) < m - 1e-9) return 'A compartment is too narrow. Reduce its rows or columns, move its dividers, or use thinner walls.';
    const b = [0, ...dividerPositions(tile, axis), size];
    for (let i = 0; i < b.length - 1; i++) {
      const extra = (i === 0 ? leanAllowance(f, s, lo) : 0) + (i === b.length - 2 ? leanAllowance(f, s, hi) : 0);
      if (b[i + 1] - b[i] - extra < m - 1e-9) return extra > 0 ? 'A flared wall leaves too little floor in the compartment beside it. Reduce the flare or height, or move the divider.' : 'A compartment is too narrow. Reduce its rows or columns, move its dividers, or use thinner walls.';
    }
  }
}
export const layoutFits = (tile: Tile, s: Settings): boolean => !layoutIssue(tile, s);

function axis(size: number, lo: number, hi: number, wall: number, centers: number[]): number[] {
  const points = [0, lo, size - hi, size];
  for (const c of centers) points.push(c - wall / 2, c + wall / 2);
  return [...new Set(points)].sort((a,b) => a-b);
}
/** A boundary-only grid mesh: floors and intersecting walls form one closed solid. Leaning perimeter walls are applied as a final vertex warp. */
export function tileGeometry(tile: Tile, s: Settings, connection?:Connection): THREE.BufferGeometry {
  if(connection&&connection.type!=='none')return connectedTrayGeometry(tile,s,connection);
  const fl=flareOf(tile,s),cx=dividerPositions(tile,'x'),cy=dividerPositions(tile,'y');
  const [l,r,fr,bk]=(['left','right','front','back'] as const).map(side=>fl.wall(side));
  const xs = axis(tile.width, l, r, s.wall, cx);
  const ys = axis(tile.length, fr, bk, s.wall, cy);
  const zs = [0, s.base, s.height];
  const nx=xs.length-1, ny=ys.length-1;
  const wallAt=(mid:number, size:number, lo:number, hi:number, centers:number[]) => mid < lo || mid > size-hi || centers.some(p=>Math.abs(mid-p)<s.wall/2+1e-7);
  const wallX=xs.slice(0,-1).map((a,i)=>wallAt((a+xs[i+1])/2,tile.width,l,r,cx)),wallY=ys.slice(0,-1).map((a,i)=>wallAt((a+ys[i+1])/2,tile.length,fr,bk,cy));
  const solid=(x:number,y:number,z:number) => x>=0&&x<nx&&y>=0&&y<ny&&z>=0&&z<2&&(z===0||wallX[x]||wallY[y]);
  const positions:number[]=[];
  const quad=(a:number[],b:number[],c:number[],d:number[])=>positions.push(...a,...b,...c,...a,...c,...d);
  for(let x=0;x<nx;x++)for(let y=0;y<ny;y++)for(let z=0;z<2;z++)if(solid(x,y,z)){
    const a=xs[x],b=xs[x+1],c=ys[y],d=ys[y+1],e=zs[z],f=zs[z+1];
    if(!solid(x-1,y,z))quad([a,c,e],[a,c,f],[a,d,f],[a,d,e]);
    if(!solid(x+1,y,z))quad([b,c,e],[b,d,e],[b,d,f],[b,c,f]);
    if(!solid(x,y-1,z))quad([a,c,e],[b,c,e],[b,c,f],[a,c,f]);
    if(!solid(x,y+1,z))quad([a,d,e],[a,d,f],[b,d,f],[b,d,e]);
    if(!solid(x,y,z-1))quad([a,c,e],[a,d,e],[b,d,e],[b,c,e]);
    if(!solid(x,y,z+1))quad([a,c,f],[b,c,f],[b,d,f],[a,d,f]);
  }
  const warp=flareWarp(tile,s);
  if(warp){checkWarp(warp,xs,ys);for(let i=0;i<positions.length;i+=3)[positions[i],positions[i+1]]=warp(positions[i],positions[i+1],positions[i+2]);}
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.computeVertexNormals();
  return geometry;
}
/** Signed volume of a closed triangle mesh, mm³. */
export function meshVolume(g:THREE.BufferGeometry):number {
  const p=g.getAttribute('position'),a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();let volume=0;
  for(let i=0;i<p.count;i+=3){a.fromBufferAttribute(p,i);b.fromBufferAttribute(p,i+1);c.fromBufferAttribute(p,i+2);volume+=a.dot(b.cross(c))/6;}
  return volume;
}
export function tileVolume(tile:Tile,s:Settings,connection?:Connection):number {
  if(connection&&connection.type!=='none'||isFlared(flareOf(tile,s))){const g=tileGeometry(tile,s,connection),volume=meshVolume(g);g.dispose();return volume;}
  const innerW=tile.width-2*s.wall,innerL=tile.length-2*s.wall;
  const openArea=(innerW-(tile.layout.columns-1)*s.wall)*(innerL-(tile.layout.rows-1)*s.wall);
  return tile.width*tile.length*s.height-openArea*(s.height-s.base);
}
export function binarySTL(tile:Tile,s:Settings,connection?:Connection):Uint8Array {
  const g=tileGeometry(tile,s,connection),p=g.getAttribute('position'),count=p.count/3;
  const bytes=new Uint8Array(84+50*count),v=new DataView(bytes.buffer);
  new TextEncoder().encodeInto(`Slotly | tile ${tile.index+1} | millimeters`,bytes.subarray(0,80));
  v.setUint32(80,count,true);
  const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3(),n=new THREE.Vector3();
  for(let i=0;i<count;i++){
    a.fromBufferAttribute(p,i*3);b.fromBufferAttribute(p,i*3+1);c.fromBufferAttribute(p,i*3+2);
    n.subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a)).normalize();
    let offset=84+i*50;
    for(const value of [...n.toArray(),...a.toArray(),...b.toArray(),...c.toArray()]) {v.setFloat32(offset,value,true);offset+=4;}
  }
  g.dispose();return bytes;
}
