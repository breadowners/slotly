import * as THREE from 'three';
import { zipSync, strToU8 } from 'fflate';
import { dividerFractions, tileGeometry, tileHasSolid, tileSettings, type Layout, type Settings, type Tile } from './geometry';
import { moduleFootprint, jointCount, openSeamCount, type Connection } from './connections';
import { BED_MARGIN, PART_GAP, defaultPrinter, type Printer } from './printers';
import { finishName, finishParams, resolveFinish } from './finish';
import { defaultOpenJoint, defaultRodConfig, rodGeometry, rodPrintHeight, type OpenSeamJoint, type RodConfig, type RodPart } from './levels';

export type Bed = { width: number; length: number; height: number; margin: number; gap: number };
export const bedFor = (p: Printer): Bed => ({ width: p.width, length: p.length, height: p.height, margin: BED_MARGIN, gap: PART_GAP });
/** The default printer's bed (Ender 3 Pro). */
export const PRINT_BED = bedFor(defaultPrinter);
export const printPackName = (p: Printer) => `slotly-${p.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')}-print-plates.zip`;
export type PrintPart = {
 id: string; label: string; kind: 'module' | 'rod'; width: number; length: number; height: number; tile?: Tile; rod?: RodPart;
 /** Optional geometry origin offset (mm) when a hollow/open-wall part's tight bounding box starts away from (0,0). */
 offsetX?: number; offsetY?: number;
 /** Conservative 2D solid footprint boxes [x0, y0, x1, y1] relative to (offsetX, offsetY) for true shape nesting of hollow parts. */
 solidBoxes?: [number, number, number, number][];
 /** Optional per-part geometry overrides (used by multi-tolerance joint fit test plates). */
 customSettings?: Settings; customConnection?: Connection; customOpenJoint?: OpenSeamJoint;
 /** Optional short label rendered on SVG bed maps (e.g. "KEY", ".20"). */
 tag?: string;
};
export type Placement = PrintPart & { x: number; y: number; rotated: boolean; rotation?: 0 | 90 | 180 | 270; placedWidth: number; placedLength: number };
export type PrintPlate = { index: number; parts: Placement[] };
type Rect = { x: number; y: number; width: number; length: number };
type WorkingPlate = PrintPlate & { free: Rect[] };
const EPS = 1e-7;

/** Compute tight 2D bounds and conservative solid wall boxes for a hollow/bottomless tile so L/U/blade pieces nest together on fewer plates. */
function hollowFootprint(tile: Tile, s: Settings, c: Connection, openJoint: OpenSeamJoint): { width: number; length: number; offsetX: number; offsetY: number; solidBoxes: [number, number, number, number][] } | null {
 const g = tileGeometry(tile, s, c, openJoint);
 const p = g.getAttribute('position');
 if (!p || p.count < 3) { g.dispose(); return null; }
 let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
 for (let i = 0; i < p.count; i++) {
  const x = p.getX(i), y = p.getY(i);
  if (x < minX) minX = x; if (x > maxX) maxX = x;
  if (y < minY) minY = y; if (y > maxY) maxY = y;
 }
 const width = maxX - minX, length = maxY - minY;
 if (!(width > 1e-4 && length > 1e-4)) { g.dispose(); return null; }
 // Rasterize every triangle's XY bounding box onto a 1 mm grid (conservative over-approximation), then run-length merge into solid boxes.
 const res = 1;
 const gw = Math.max(1, Math.ceil(width / res)), gh = Math.max(1, Math.ceil(length / res));
 const grid = new Uint8Array(gw * gh);
 for (let i = 0; i < p.count; i += 3) {
  const x0 = Math.min(p.getX(i), p.getX(i + 1), p.getX(i + 2)) - minX;
  const x1 = Math.max(p.getX(i), p.getX(i + 1), p.getX(i + 2)) - minX;
  const y0 = Math.min(p.getY(i), p.getY(i + 1), p.getY(i + 2)) - minY;
  const y1 = Math.max(p.getY(i), p.getY(i + 1), p.getY(i + 2)) - minY;
  const ix0 = Math.max(0, Math.floor(x0 / res)), ix1 = Math.min(gw - 1, Math.floor(x1 / res));
  const iy0 = Math.max(0, Math.floor(y0 / res)), iy1 = Math.min(gh - 1, Math.floor(y1 / res));
  for (let iy = iy0; iy <= iy1; iy++) {
   const row = iy * gw;
   for (let ix = ix0; ix <= ix1; ix++) grid[row + ix] = 1;
  }
 }
 g.dispose();
 // Merge contiguous horizontal runs and merge identical vertical strips so a typical L/U/blade becomes ~4–30 boxes.
 const boxes: [number, number, number, number][] = [];
 const active = new Map<string, [number, number, number, number]>();
 for (let iy = 0; iy < gh; iy++) {
  const row = iy * gw;
  const seen = new Set<string>();
  let ix = 0;
  while (ix < gw) {
   while (ix < gw && !grid[row + ix]) ix++;
   if (ix >= gw) break;
   const start = ix;
   while (ix < gw && grid[row + ix]) ix++;
   const x0 = start * res, x1 = Math.min(width, ix * res);
   const y0 = iy * res, y1 = Math.min(length, (iy + 1) * res);
   const key = `${start}:${ix}`;
   seen.add(key);
   const prev = active.get(key);
   if (prev) prev[3] = y1;
   else { const b: [number, number, number, number] = [x0, y0, x1, y1]; active.set(key, b); boxes.push(b); }
  }
  for (const k of [...active.keys()]) if (!seen.has(k)) active.delete(k);
 }
 return { width, length, offsetX: minX, offsetY: minY, solidBoxes: boxes };
}

export function printParts(
 tiles: Tile[],
 s: Settings,
 c: Connection,
 openJoint: OpenSeamJoint = defaultOpenJoint,
 rods: RodPart[] = [],
 printRods = true,
): PrintPart[] {
 const multi = tiles.some(t => (t.level ?? 0) > 0);
 const mods: PrintPart[] = tiles.filter(tile => tileHasSolid(tile, s)).map(tile => {
  const lv = tile.level ?? 0, n = String(tile.index + 1).padStart(2, '0');
  const ts = tileSettings(tile, s);
  const hollow = ts.bottomless ? hollowFootprint(tile, s, c, openJoint) : null;
  const dims = hollow ?? moduleFootprint(tile, s, c, openJoint.floorDepth);
  return {
   id: multi ? `l${lv + 1}-module-${tile.index + 1}` : `module-${tile.index + 1}`,
   label: multi ? `L${lv + 1} · Module ${n}` : `Module ${n}`,
   kind: 'module',
   width: dims.width,
   length: dims.length,
   ...(hollow ? { offsetX: hollow.offsetX, offsetY: hollow.offsetY, solidBoxes: hollow.solidBoxes } : {}),
   height: tile.height ?? s.height,
   tile,
  };
 });
 const rodParts: PrintPart[] = printRods
  ? rods.map(rod => ({
   id: rod.id,
   label: rod.label,
   kind: 'rod',
   width: rod.length,
   length: rod.diameter,
   height: rodPrintHeight(rod.diameter),
   rod,
  }))
  : [];
 return [...mods, ...rodParts];
}

function intersects(a: Rect,b: Rect): boolean { return a.x < b.x+b.width-EPS && a.x+a.width > b.x+EPS && a.y < b.y+b.length-EPS && a.y+a.length > b.y+EPS; }
function contains(a: Rect,b: Rect): boolean { return a.x<=b.x+EPS && a.y<=b.y+EPS && a.x+a.width>=b.x+b.width-EPS && a.y+a.length>=b.y+b.length-EPS; }
function reserve(free: Rect[],used: Rect): Rect[] {
 const split: Rect[]=[];
 for(const r of free){
  if(!intersects(r,used)){split.push(r);continue;}
  if(used.x>r.x+EPS)split.push({...r,width:used.x-r.x});
  if(used.x+used.width<r.x+r.width-EPS)split.push({...r,x:used.x+used.width,width:r.x+r.width-used.x-used.width});
  if(used.y>r.y+EPS)split.push({...r,length:used.y-r.y});
  if(used.y+used.length<r.y+r.length-EPS)split.push({...r,y:used.y+used.length,length:r.y+r.length-used.y-used.length});
 }
 return split.filter((r,i)=>r.width>EPS&&r.length>EPS&&!split.some((other,j)=>i!==j&&contains(other,r)&&(j<i||!contains(r,other))));
}
function rotateBoxes(boxes: [number, number, number, number][], w: number, l: number, deg: 0 | 90 | 180 | 270): [number, number, number, number][] {
 if (deg === 0) return boxes;
 if (deg === 90) return boxes.map(([x0, y0, x1, y1]) => [l - y1, x0, l - y0, x1]);
 if (deg === 180) return boxes.map(([x0, y0, x1, y1]) => [w - x1, l - y1, w - x0, l - y0]);
 return boxes.map(([x0, y0, x1, y1]) => [y0, w - x1, y1, w - x0]);
}

/**
 * 2D shape-nesting packer for plates containing hollow/open-wall parts (L-shapes, U-shapes, blades).
 * Tests all 4 orthogonal orientations (0°/90°/180°/270°) against a dilated occupancy grid so hollow pieces
 * interlock cleanly into each other's open space while maintaining >= bed.gap physical clearance everywhere.
 */
function packPlatesNested(parts: PrintPart[], bed: Bed): PrintPlate[] {
 const usableW = bed.width - 2 * bed.margin, usableL = bed.length - 2 * bed.margin;
 const step = Math.max(2, Math.ceil(Math.max(usableW, usableL) / 140));
 const cols = Math.max(1, Math.ceil(usableW / step)), rows = Math.max(1, Math.ceil(usableL / step));
 type NestedPlate = { index: number; parts: Placement[]; blocked: Uint8Array; maxX: number; maxY: number };
 const plates: NestedPlate[] = [];
 // Sort by solid area descending, then longest side descending so big L/U frames place first and blades tuck into cavities.
 const solidArea = (p: PrintPart) => p.solidBoxes ? p.solidBoxes.reduce((n, [x0, y0, x1, y1]) => n + (x1 - x0) * (y1 - y0), 0) : p.width * p.length;
 const ordered = [...parts].sort((a, b) => solidArea(b) - solidArea(a) || Math.max(b.width, b.length) - Math.max(a.width, a.length) || a.id.localeCompare(b.id, undefined, { numeric: true }));

 for (const part of ordered) {
  if (![part.width, part.length, part.height].every(n => Number.isFinite(n) && n > 0)) throw new Error(`${part.label} has invalid print dimensions.`);
  if (part.height > bed.height + EPS) throw new Error(`${part.label} is taller than the ${bed.height} mm build height.`);
  if (Math.min(part.width, part.length) > Math.min(usableW, usableL) + EPS || Math.max(part.width, part.length) > Math.max(usableW, usableL) + EPS) {
   throw new Error(`${part.label} does not fit the ${bed.width} × ${bed.length} mm bed.`);
  }
  const baseBoxes: [number, number, number, number][] = part.solidBoxes ?? [[0, 0, part.width, part.length]];
  const rots: (0 | 90 | 180 | 270)[] = part.solidBoxes ? [0, 90, 180, 270] : [0, 90];
  const variants = rots.map(deg => {
   const pw = deg === 90 || deg === 270 ? part.length : part.width;
   const pl = deg === 90 || deg === 270 ? part.width : part.length;
   if (pw > usableW + EPS || pl > usableL + EPS) return null;
   const rBoxes = rotateBoxes(baseBoxes, part.width, part.length, deg);
   // Precompute local occupied grid cell offsets for fast collision probing.
   const cells: number[] = [];
   const seen = new Set<number>();
   for (const [x0, y0, x1, y1] of rBoxes) {
    const cx0 = Math.max(0, Math.floor(x0 / step)), cx1 = Math.floor((x1 - 1e-6) / step);
    const cy0 = Math.max(0, Math.floor(y0 / step)), cy1 = Math.floor((y1 - 1e-6) / step);
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
     const k = cy * 1024 + cx;
     if (!seen.has(k)) { seen.add(k); cells.push(cx, cy); }
    }
   }
   return { deg, pw, pl, rBoxes, cells, maxGx: Math.floor((usableW - pw + EPS) / step), maxGy: Math.floor((usableL - pl + EPS) / step) };
  }).filter((v): v is NonNullable<typeof v> => v !== null);

  type Candidate = { plate: NestedPlate; deg: 0 | 90 | 180 | 270; pw: number; pl: number; gx: number; gy: number; rBoxes: [number, number, number, number][]; score: number };
  let best: Candidate | undefined;
  const search = (plate: NestedPlate) => {
   const blocked = plate.blocked;
   for (const v of variants) {
    const { deg, pw, pl, rBoxes, cells, maxGx, maxGy } = v;
    const cellLen = cells.length;
    for (let gy = 0; gy <= maxGy; gy++) {
     for (let gx = 0; gx <= maxGx; gx++) {
      let ok = true;
      for (let i = 0; i < cellLen; i += 2) {
       const bx = gx + cells[i], by = gy + cells[i + 1];
       if (bx >= cols || by >= rows || blocked[by * cols + bx]) { ok = false; break; }
      }
      if (!ok) continue;
      const nx = Math.max(plate.maxX, gx * step + pw), ny = Math.max(plate.maxY, gy * step + pl);
      // Prefer tight overall footprint on the plate, breaking ties toward front-left corner.
      const score = (nx + ny) + (gy * step + gx * step) * 0.01;
      if (!best || score < best.score - 1e-6) best = { plate, deg, pw, pl, gx, gy, rBoxes, score };
     }
    }
   }
  };
  for (const plate of plates) { search(plate); if (best) break; }
  if (!best) {
   const plate: NestedPlate = { index: plates.length, parts: [], blocked: new Uint8Array(cols * rows), maxX: 0, maxY: 0 };
   plates.push(plate);
   search(plate);
  }
  if (!best) throw new Error(`Could not place ${part.label}.`);
  const chosen = best;
  const x = bed.margin + chosen.gx * step, y = bed.margin + chosen.gy * step;
  chosen.plate.parts.push({
   ...part,
   x, y,
   rotated: chosen.deg === 90 || chosen.deg === 270,
   rotation: chosen.deg,
   placedWidth: chosen.pw,
   placedLength: chosen.pl,
  });
  chosen.plate.maxX = Math.max(chosen.plate.maxX, chosen.gx * step + chosen.pw);
  chosen.plate.maxY = Math.max(chosen.plate.maxY, chosen.gy * step + chosen.pl);
  // Dilate every placed solid box by bed.gap + step so any subsequent part keeps >= bed.gap true clearance everywhere.
  const pad = bed.gap + step;
  for (const [bx0, by0, bx1, by1] of chosen.rBoxes) {
   const ix0 = Math.max(0, Math.floor((chosen.gx * step + bx0 - pad) / step));
   const ix1 = Math.min(cols - 1, Math.ceil((chosen.gx * step + bx1 + pad) / step) - 1);
   const iy0 = Math.max(0, Math.floor((chosen.gy * step + by0 - pad) / step));
   const iy1 = Math.min(rows - 1, Math.ceil((chosen.gy * step + by1 + pad) / step) - 1);
   for (let iy = iy0; iy <= iy1; iy++) {
    const row = iy * cols;
    for (let ix = ix0; ix <= ix1; ix++) chosen.plate.blocked[row + ix] = 1;
   }
  }
 }
 return plates.map(({ index, parts }) => ({ index, parts }));
}

/** MaxRects best-short-side packing (or 2D shape nesting when hollow/bottomless parts are present), with fixed safety border. */
export function packPlates(parts: PrintPart[],bed: Bed=PRINT_BED): PrintPlate[] {
 if (parts.some(p => p.solidBoxes && p.solidBoxes.length > 0)) return packPlatesNested(parts, bed);
 const plates:WorkingPlate[]=[];
 const ordered=[...parts].sort((a,b)=>Math.max(b.width,b.length)-Math.max(a.width,a.length)||b.width*b.length-a.width*a.length||a.id.localeCompare(b.id,undefined,{numeric:true}));
 for(const part of ordered){
  if(![part.width,part.length,part.height].every(n=>Number.isFinite(n)&&n>0))throw new Error(`${part.label} has invalid print dimensions.`);
  if(part.height>bed.height+EPS)throw new Error(`${part.label} is taller than the ${bed.height} mm build height.`);
  if(Math.min(part.width,part.length)>Math.min(bed.width,bed.length)-2*bed.margin+EPS||Math.max(part.width,part.length)>Math.max(bed.width,bed.length)-2*bed.margin+EPS)throw new Error(`${part.label} does not fit the ${bed.width} × ${bed.length} mm bed.`);
  type Candidate={plate:WorkingPlate;rect:Rect;rotated:boolean;short:number;long:number;width:number;length:number};
  let best:Candidate|undefined;
  const search=(plate:WorkingPlate)=>{
   for(const rect of plate.free)for(const rotated of [false,true]){
    const width=(rotated?part.length:part.width)+bed.gap,length=(rotated?part.width:part.length)+bed.gap;
    if(width>rect.width+EPS||length>rect.length+EPS)continue;
    const short=Math.min(rect.width-width,rect.length-length),long=Math.max(rect.width-width,rect.length-length);
    if(!best||short<best.short-EPS||Math.abs(short-best.short)<EPS&&long<best.long-EPS)best={plate,rect,rotated,short,long,width,length};
   }
  };
  // Fill earlier plates first; this keeps exports predictable and uses existing plate space.
  for(const plate of plates){search(plate);if(best)break;}
  if(!best){const plate:WorkingPlate={index:plates.length,parts:[],free:[{x:0,y:0,width:bed.width-2*bed.margin+bed.gap,length:bed.length-2*bed.margin+bed.gap}]};plates.push(plate);search(plate);}
  if(!best)throw new Error(`Could not place ${part.label}.`);
  const chosen=best as Candidate;
  chosen.plate.parts.push({...part,x:chosen.rect.x+bed.margin,y:chosen.rect.y+bed.margin,rotated:chosen.rotated,placedWidth:chosen.width-bed.gap,placedLength:chosen.length-bed.gap});
  chosen.plate.free=reserve(chosen.plate.free,{x:chosen.rect.x,y:chosen.rect.y,width:chosen.width,length:chosen.length});
 }
 return plates.map(({index,parts})=>({index,parts}));
}
export function planPlates(tiles: Tile[],s: Settings,c: Connection,printer: Printer=defaultPrinter,openJoint: OpenSeamJoint=defaultOpenJoint,rods: RodPart[]=[],printRods=true): PrintPlate[]{ return packPlates(printParts(tiles,s,c,openJoint,rods,printRods),bedFor(printer)); }
function escapeXML(s:string):string{return s.replace(/[<>&"']/g,x=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[x]!));}
function format(n:number):string { return Number(n.toFixed(6)).toString(); }
export function placedGeometry(part:Placement,s:Settings,c:Connection,openJoint:OpenSeamJoint=defaultOpenJoint):THREE.BufferGeometry{
 if(part.kind==='rod'){
  if(!part.rod)throw new Error('A printable rod needs its rod specification.');
  const g=rodGeometry(part.rod,'flat');
  if(part.rotated){g.rotateZ(Math.PI/2);g.translate(part.length,0,0);}
  g.translate(part.x,part.y,0);return g;
 }
 if(!part.tile)throw new Error('A printable module needs its tray geometry.');
 const g=tileGeometry(part.tile,part.customSettings??s,part.customConnection??c,part.customOpenJoint??openJoint);
 if(part.offsetX||part.offsetY)g.translate(-(part.offsetX||0),-(part.offsetY||0),0);
 const deg=part.rotation??(part.rotated?90:0);
 if(deg===90){g.rotateZ(Math.PI/2);g.translate(part.length,0,0);}
 else if(deg===180){g.rotateZ(Math.PI);g.translate(part.width,part.length,0);}
 else if(deg===270){g.rotateZ(-Math.PI/2);g.translate(0,part.width,0);}
 g.translate(part.x,part.y,0);return g;
}

/** Smallest free space between two parts of a plate, mm (Infinity with fewer than two), measured on what is printed: a tray inside another one's open side counts with its true distance. */
export function plateClearance({parts}:PrintPlate):number{
 const solid=parts.map(p=>(p.solidBoxes?rotateBoxes(p.solidBoxes,p.width,p.length,p.rotation??(p.rotated?90:0)):[[0,0,p.placedWidth,p.placedLength]]).map(([x0,y0,x1,y1])=>[p.x+x0,p.y+y0,p.x+x1,p.y+y1]));
 let least=Infinity;
 solid.forEach((a,i)=>solid.slice(i+1).forEach(b=>{for(const [ax0,ay0,ax1,ay1] of a)for(const [bx0,by0,bx1,by1] of b)least=Math.min(least,Math.hypot(Math.max(0,ax0-bx1,bx0-ax1),Math.max(0,ay0-by1,by0-ay1)));}));
 return least;
}

/** Core 3MF with independent named objects. Coordinates are baked to preserve nesting. */
export function plate3MF(plate:PrintPlate,s:Settings,c:Connection,printer:Printer=defaultPrinter,openJoint:OpenSeamJoint=defaultOpenJoint):Uint8Array{
 const objects=plate.parts.map((part,index)=>{
  const g=placedGeometry(part,s,c,openJoint),p=g.getAttribute('position'),vertices:string[]=[],triangles:string[]=[],vertexMap=new Map<string,number>();
  for(let i=0;i<p.count;i+=3){const ids:number[]=[];
   for(let j=0;j<3;j++){
    const xyz=[p.getX(i+j),p.getY(i+j),p.getZ(i+j)].map(format),key=xyz.join(' ');let id=vertexMap.get(key);
    if(id===undefined){id=vertexMap.size;vertexMap.set(key,id);vertices.push(`<vertex x="${xyz[0]}" y="${xyz[1]}" z="${xyz[2]}"/>`);}ids.push(id);
   }
   triangles.push(`<triangle v1="${ids[0]}" v2="${ids[1]}" v3="${ids[2]}"/>`);
  }
  g.dispose();return `<object id="${index+1}" type="model" name="${escapeXML(part.label)}"><mesh><vertices>${vertices.join('')}</vertices><triangles>${triangles.join('')}</triangles></mesh></object>`;
 });
 const xml=`<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">Slotly — Plate ${plate.index+1}</metadata><metadata name="Application">Slotly</metadata><metadata name="Description">${escapeXML(printer.name)} ${printer.width} x ${printer.length} x ${printer.height} mm. Pre-arranged with ${BED_MARGIN} mm edge margin and ${PART_GAP} mm between parts. Select your printer and filament profile before slicing.</metadata><resources>${objects.join('')}</resources><build>${plate.parts.map((_,i)=>`<item objectid="${i+1}"/>`).join('')}</build></model>`;
 return zipSync({
  '[Content_Types].xml':strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
  '_rels/.rels':strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
  '3D/3dmodel.model':strToU8(xml)
 });
}
/** A combined STL preserves the same arrangement for slicers without 3MF support. */
export function plateSTL(plate:PrintPlate,s:Settings,c:Connection,openJoint:OpenSeamJoint=defaultOpenJoint):Uint8Array{
 const geometries=plate.parts.map(part=>placedGeometry(part,s,c,openJoint));
 const count=geometries.reduce((n,g)=>n+g.getAttribute('position').count/3,0),bytes=new Uint8Array(84+50*count),view=new DataView(bytes.buffer);
 new TextEncoder().encodeInto(`Slotly | arranged plate ${plate.index+1} | millimeters`,bytes.subarray(0,80));view.setUint32(80,count,true);
 let facet=0;const a=new THREE.Vector3(),b=new THREE.Vector3(),d=new THREE.Vector3(),n=new THREE.Vector3();
 for(const g of geometries){const p=g.getAttribute('position');for(let i=0;i<p.count;i+=3){a.fromBufferAttribute(p,i);b.fromBufferAttribute(p,i+1);d.fromBufferAttribute(p,i+2);n.subVectors(b,a).cross(new THREE.Vector3().subVectors(d,a)).normalize();let offset=84+facet++*50;for(const value of [...n.toArray(),...a.toArray(),...b.toArray(),...d.toArray()]){view.setFloat32(offset,value,true);offset+=4;}}g.dispose();}
 return bytes;
}
/**
 * Draw the actual exported mesh from above, including floors, compartment walls, integrated joints and the edge finish
 * (rounded corners and pocket radii, rim breaks drawn as wall, floor fillets as floor): an ink line
 * drawing on paper. Wall tops are ink; the visible inside slope of a flared wall is a light hatched (or, in
 * thumbnails, flat) band between its top and base, never solid ink. Module labels scale with the bed.
 * `thumb`: a small-size version for 44–52 px list thumbnails: cropped to the parts, walls stroked 1 px on screen, no bed frame or labels.
 */
/** Plate drawing colors. LIGHT (paper) is also the exported SVG; DARK matches the graphite theme on screen. */
export type PlatePalette={bed:string;margin:string;floor:string;slope:string;hatch:string;walls:string;label:string;caption:string};
export const PLATE_LIGHT:PlatePalette={bed:'#ffffff',margin:'#00a3b7',floor:'#f4f4f3',slope:'#e4e4e2',hatch:'#6e6e6c',walls:'#0a0a0a',label:'#0a0a0a',caption:'#4a4a49'};
export const PLATE_DARK:PlatePalette={bed:'#0a0a0a',margin:'#2ccfe0',floor:'#1a1a1a',slope:'#2c2c2b',hatch:'#8d8d8a',walls:'#f6f6f3',label:'#f6f6f3',caption:'#b9b9b6'};
const dividerNote=(l:Layout)=>`${l.columns===2?`, ${Number((dividerFractions(l,'x')[0]*100).toFixed(1))}% column split`:l.xs?', custom column dividers':''}${l.ys?', custom row dividers':''}`;
/**
 * One surface of a top view as SVG path data: the boundary loops of its triangles (top-view counterclockwise, flat
 * xy triples), shared edges cancelled, so a filleted surface is a few rings instead of thousands of triangles. All
 * loops keep the triangles' winding, so the default nonzero fill paints exactly the union. y is flipped to the bed.
 */
function outline(t:number[],length:number):string{
 const key=(x:number,y:number)=>`${format(x)},${format(y)}`,open=new Map<string,number>(),at=new Map<string,[number,number]>();
 for(let i=0;i<t.length;i+=6)for(let k=0;k<3;k++){
  const a=key(t[i+k*2],t[i+k*2+1]),b=key(t[i+(k+1)%3*2],t[i+(k+1)%3*2+1]);
  if(a===b)continue;
  at.set(a,[t[i+k*2],t[i+k*2+1]]);
  const back=`${b}|${a}`,n=open.get(back);
  if(n)n>1?open.set(back,n-1):open.delete(back);else open.set(`${a}|${b}`,(open.get(`${a}|${b}`)??0)+1);
 }
 const next=new Map<string,string[]>();
 for(const [e,n] of open){const [a,b]=e.split('|');for(let k=0;k<n;k++)(next.get(a)??next.set(a,[]).get(a)!).push(b);}
 const p=(k:string)=>{const [x,y]=at.get(k)!;return `${Number(x.toFixed(3))},${Number((length-y).toFixed(3))}`;};
 let d='';
 for(const [start,list] of next)while(list.length){
  let cur=list.pop()!,ring=`M${p(start)}`;
  for(let guard=0;cur!==start&&guard<1e6;guard++){ring+=`L${p(cur)}`;const out=next.get(cur);if(!out?.length)break;cur=out.pop()!;}
  d+=`${ring}Z`;
 }
 return d;
}
export function plateSVG(plate:PrintPlate,s:Settings,c:Connection,caption=true,printer:Printer=defaultPrinter,palette:PlatePalette=PLATE_LIGHT,thumb=false,openJoint:OpenSeamJoint=defaultOpenJoint):string{
 const bed=bedFor(printer),fontScale=Math.max(1,Math.max(bed.width,bed.length)/220),finish=finishParams(s);
 const multi=plate.parts.some(p=>(p.tile?.level??0)>0);
 const drawings=plate.parts.map(part=>{
  const partSettings=part.customSettings??s;
  const partFinish=part.customSettings?finishParams(part.customSettings):finish;
  const partBottomless=!!(part.tile?tileSettings(part.tile,partSettings).bottomless:partSettings.bottomless);
  const partBase=partBottomless?0:partSettings.base;
  const geometry=placedGeometry(part,s,c,openJoint),positions=geometry.getAttribute('position');
  const floors:number[]=[],walls:number[]=[],slopes:number[]=[];
  let labelX=part.x+part.placedWidth/2,labelY=bed.length-part.y-part.placedLength/2,largestFloor=0,largestWall=0,wallLabelX=labelX,wallLabelY=labelY;
  for(let i=0;i<positions.count;i+=3){
   const ax=positions.getX(i),ay=positions.getY(i),az=positions.getZ(i);
   const bx=positions.getX(i+1),by=positions.getY(i+1),bz=positions.getZ(i+1);
   const cx=positions.getX(i+2),cy=positions.getY(i+2),cz=positions.getZ(i+2);
   // Vertical faces disappear in a true top view; bottom faces face away.
   const area=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
   if(area<=1e-6)continue;
   if(part.kind==='rod'){
    walls.push(ax,ay,bx,by,cx,cy);
    continue;
   }
   // Wall tops include their edge break (rim); compartment floors include the floor fillet; other upward-facing
   // slopes (the inside of a flared wall) are their own surface.
   const zMin=Math.min(az,bz,cz),zMax=Math.max(az,bz,cz);
   if(zMin>=part.height-partFinish.rim-1e-4){
    walls.push(ax,ay,bx,by,cx,cy);
    if(area>largestWall){largestWall=area;wallLabelX=(ax+bx+cx)/3;wallLabelY=bed.length-(ay+by+cy)/3;}
   }
   else if(zMax>partBase+partFinish.floor+1e-4){slopes.push(ax,ay,bx,by,cx,cy);continue;}
   else{
    floors.push(ax,ay,bx,by,cx,cy);
    if(area>largestFloor){largestFloor=area;labelX=(ax+bx+cx)/3;labelY=bed.length-(ay+by+cy)/3;}
   }
  }
  if(!largestFloor&&largestWall&&part.solidBoxes){labelX=wallLabelX;labelY=wallLabelY;}
  geometry.dispose();
  const description=part.tag?`${part.label}`:part.tile?`${part.label}: ${part.tile.layout.columns} columns, ${part.tile.layout.rows} rows${dividerNote(part.tile.layout)}${s.flare?`, ${s.flare}° wall flare`:''}`:part.rod?`${part.label}: Ø${part.rod.diameter} × ${Number(part.rod.length.toFixed(1))} mm support rod`:part.label;
  const stroke=thumb?` stroke="${palette.walls}" stroke-width="1.1" stroke-linejoin="round" vector-effect="non-scaling-stroke"`:` stroke="${palette.walls}" stroke-width="0.35" stroke-linejoin="round"`;
  const tagText=part.tag??(part.rod?`R${String(part.rod.index+1).padStart(2,'0')}`:multi?`L${(part.tile!.level??0)+1}·${String(part.tile!.index+1).padStart(2,'0')}`:String(part.tile!.index+1).padStart(2,'0'));
  const fontSize=part.tag?Math.min(Math.max(bed.width,bed.length)*0.032,Math.min(part.placedWidth,part.placedLength)*0.32):part.rod?Math.min(Math.max(bed.width,bed.length)*0.035,Math.min(part.placedWidth,part.placedLength)*0.75):part.solidBoxes?Math.max(6,Math.min(Math.max(bed.width,bed.length)*0.048,Math.min(part.placedWidth,part.placedLength)*0.6)):Math.min(Math.max(bed.width,bed.length)*0.075,Math.min(part.placedWidth,part.placedLength)*0.4);
  const label=thumb?'':`<text x="${format(labelX)}" y="${format(labelY)}" font-size="${format(fontSize)}" font-weight="500" font-family="'Helvetica Neue',Helvetica,Arial,sans-serif" text-anchor="middle" dominant-baseline="middle" fill="${part.rod?palette.floor:palette.label}" stroke="${part.rod?palette.walls:palette.floor}" stroke-width="${format(Math.max(bed.width,bed.length)*(part.rod?0.006:0.012))}" paint-order="stroke">${tagText}</text>`;
  return `<g data-part-id="${escapeXML(part.id)}"><title>${escapeXML(description)}</title>${floors.length?`<path data-surface="floor" d="${outline(floors,bed.length)}" fill="${palette.floor}"/>`:''}${slopes.length?`<path data-surface="slope" d="${outline(slopes,bed.length)}" fill="${thumb?palette.slope:'url(#slope)'}"/>`:''}<path data-surface="walls" d="${outline(walls,bed.length)}" fill="${palette.walls}"${stroke}/>${label}</g>`;
 }).join('');
 const hatch=`<defs><pattern id="slope" patternUnits="userSpaceOnUse" width="2.5" height="2.5" patternTransform="rotate(45)"><rect width="2.5" height="2.5" fill="${palette.slope}"/><path d="M0 0V2.5" stroke="${palette.hatch}" stroke-width="0.3"/></pattern></defs>`;
 if(thumb){
  const x0=Math.min(...plate.parts.map(p=>p.x)),x1=Math.max(...plate.parts.map(p=>p.x+p.placedWidth)),y0=Math.min(...plate.parts.map(p=>bed.length-p.y-p.placedLength)),y1=Math.max(...plate.parts.map(p=>bed.length-p.y));
  const size=Math.max(x1-x0,y1-y0,1)*1.08,cx=(x0+x1)/2,cy=(y0+y1)/2,vb=[cx-size/2,cy-size/2,size,size].map(format).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"><title>Slotly plate ${plate.index+1}</title><rect x="${format(cx-size/2)}" y="${format(cy-size/2)}" width="${format(size)}" height="${format(size)}" fill="${palette.bed}"/>${drawings}</svg>`;
 }
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${bed.width} ${format(bed.length+(caption?30*fontScale:0))}"><title>Slotly plate ${plate.index+1} — actual model top view</title>${hatch}<rect width="${bed.width}" height="${bed.length}" fill="${palette.bed}"/><rect x="0.5" y="0.5" width="${bed.width-1}" height="${bed.length-1}" fill="none" stroke="${palette.walls}" stroke-width="1"/><rect x="${bed.margin}" y="${bed.margin}" width="${bed.width-2*bed.margin}" height="${bed.length-2*bed.margin}" fill="none" stroke="${palette.margin}" stroke-width="0.8" stroke-dasharray="8 2 1.5 2"/>${drawings}${caption?`<text x="${bed.width/2}" y="${format(bed.length+17*fontScale)}" font-size="${format(9*fontScale)}" font-family="ui-monospace,Menlo,monospace" text-anchor="middle" fill="${palette.caption}">Plate ${plate.index+1} · ${plate.parts.length} ${plate.parts.length===1?'part':'parts'} · ${escapeXML(printer.name)}</text>`:''}</svg>`;
}

/** One line for the print pack: the finish preset (or custom) and its values. */
export function finishText(s:Settings,tiles:Tile[],c:Connection):string{
 const f=resolveFinish(s),n=(v:number)=>Number(v.toFixed(2));
 return `Edge finish: ${finishName(s,tiles,c).toUpperCase()}. Outer corners R${n(f.corner)}, compartment corners R${n(f.pocket)}, floor fillet R${n(f.floor)}, top edges ${f.rim==='none'||!f.rimSize?'sharp':f.rim==='chamfer'?`${n(f.rimSize)} mm x 45 deg chamfer`:`R${n(f.rimSize)} fillet`}, foot ${f.foot?`${n(f.foot)} mm x 45 deg chamfer`:'sharp'} (mm).`;
}
export function printPack(
 plates:PrintPlate[],
 tiles:Tile[],
 s:Settings,
 c:Connection,
 project:unknown,
 printer:Printer=defaultPrinter,
 openJoint:OpenSeamJoint=defaultOpenJoint,
 rods:RodPart[]=[],
 rodConfig:RodConfig=defaultRodConfig,
):Uint8Array{
 const files:Record<string,Uint8Array>={},bed=bedFor(printer);
 for(const plate of plates){const name=`plate-${String(plate.index+1).padStart(2,'0')}`;
  files[`plates/${name}.3mf`]=plate3MF(plate,s,c,printer,openJoint);
  files[`optional-plate-stls/${name}.stl`]=plateSTL(plate,s,c,openJoint);
  files[`layouts/${name}.svg`]=strToU8(plateSVG(plate,s,c,true,printer,PLATE_LIGHT,false,openJoint));
 }
 const openCount=openSeamCount(tiles);
 const levelCount=Math.max(1,...tiles.map(t=>(t.level??0)+1));
 const rodSummary=rods.length?`\nMULTI-LEVEL STACKING (${levelCount} levels)\nSupport rods: ${rods.length} rods, Ø${rodConfig.diameter} mm, ${rodConfig.printRods?'included on the print plates (printed flat on a 45° chord for strength, no supports)':'not printed — cut off-the-shelf dowels/rods to length'}.\n${[...new Set(rods.map(r=>`L${r.levelBelow+1}→L${r.levelAbove+1}: ${rods.filter(x=>x.levelBelow===r.levelBelow).length} × Ø${r.diameter} × ${Number(r.length.toFixed(1))} mm`))].join('\n')}\nInsert rods into the lower level's corner sockets, then lower the upper level's bottom sockets onto the rod tops.\n`:'';
 const openSummary=openCount?`\nMERGED BIGGER SPACES (${openCount} open ${openCount===1?'seam':'seams'})\nOpen seams use integrated floor dovetails (${openJoint.floorCount} per seam, ${openJoint.floorWidth} mm wide × ${openJoint.floorDepth} mm deep, ${openJoint.tolerance} mm clearance)${openJoint.wallLock?' plus flush stepped half-lap wall joints':''}. Lower each neighboring piece vertically to lock the floor dovetails and align the split walls cleanly.\n`:'';
 files['project.slotly.json']=strToU8(JSON.stringify(project,null,2));
 files['plate-manifest.json']=strToU8(JSON.stringify({printer:printer.name,printerId:printer.id,units:'millimeters',bed,plateCount:plates.length,levelCount,moduleCount:tiles.length,rodCount:rods.length,printRods:rodConfig.printRods,connection:c,jointCount:jointCount(tiles,c),openSeamCount:openCount,openJoint:openCount?openJoint:undefined,rodConfig:rods.length?rodConfig:undefined,plates:plates.map(p=>({plate:p.index+1,file:`plates/plate-${String(p.index+1).padStart(2,'0')}.3mf`,parts:p.parts.map(({tile,rod,solidBoxes,...part})=>({...part,level:tile?(tile.level??0)+1:undefined,moduleIndex:tile?tile.index+1:undefined,rodLength:rod?.length,rodDiameter:rod?.diameter}))}))},null,2));
 files['START-HERE.txt']=strToU8(`SLOTLY — Automatically arranged print plates\n\n${plates.length} ${plates.length===1?'plate':'plates'} for your ${printer.name}. All measurements are millimeters.\n\n1. Open ONE file from plates/ in PrusaSlicer. Its complete modules, including integrated joints, are already arranged.\n2. Select your ${printer.name} printer profile and the filament/print settings you use.\n3. Slice and print. Repeat for the remaining plate files. No manual nesting is needed.\n\n3MF files contain positioned individual objects, not machine-specific G-code or slicer presets.\nKeep their existing arrangement. Do not open all plates together on one bed.\nEach complete tray is printed in one piece, with no gluing required.\n\nPRINT BED AND CLEARANCES\nPrinter: ${printer.name}. Build volume: ${bed.width} x ${bed.length} x ${bed.height} mm.\nEdge margin: ${bed.margin} mm. Minimum distance between parts: ${bed.gap} mm.\nPrint layers normally (all objects together); do not enable sequential object-by-object printing.\nA brim up to 2 mm leaves room between parts. Check brim, skirt, purge line, and your physical bed clips before printing.\n\nWHAT IS IN THIS PACK\nplates/: Recommended 3MF files, one already-arranged print plate per file.\noptional-plate-stls/: The same arrangements as combined STL files, as an alternative.\nUse either a plate's 3MF or its STL, not both: both contain the same parts.\nlayouts/: Visual bed maps showing each plate's modules, compartments, and joints.\nplate-manifest.json: Every part, plate assignment, position, rotation, and footprint.\nproject.slotly.json: Reopen the editable design in Slotly.\n\nPLATE CONTENTS\n${plates.map(p=>`Plate ${p.index+1}: ${p.parts.map(x=>x.label).join(', ')}`).join('\n')}\n\nDRAWER\nInside: ${s.width} x ${s.length} x ${s.drawerHeight} mm.\nOrganizer height including base: ${s.height} mm. Walls: ${s.wall} mm. Base: ${s.bottomless?'bottomless (open divider frame, no floor)':`${s.base} mm`}.\n${finishText(s,tiles,c)}\nEdge clearance: ${s.clearance} mm per side. Module gap in the drawer: ${s.gap} mm.\n${c.type==='none'?'Connections: none. Place the finished trays side by side.':`Connections: ${c.type==='dovetail'?'vertical slide-fit dovetails':'straight tongue-and-slot joints'} printed directly into the trays. No separate connector pieces. Lower a neighboring tray vertically so its receivers slide over the tabs. Work from the front-left corner across each row, then continue with the next row; assemble outside the drawer if needed. Dovetails resist sideways separation; straight tongues provide alignment and can pull apart sideways. Joint width: ${c.width} mm; depth: ${c.depth} mm; clearance: ${c.tolerance} mm; ${c.count} per shared edge. Receiver pockets keep a solid inner wall. Print a pair of modules first to check fit for your printer.`}${openSummary}${rodSummary}\n\nDisplay color does not affect geometry. Select your actual filament in PrusaSlicer.\nUse PrusaSlicer for actual material use and print time.\n`);
 return zipSync(files);
}
