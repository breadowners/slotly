import * as THREE from 'three';
import { zipSync, strToU8 } from 'fflate';
import { tileGeometry, type Settings, type Tile } from './geometry';
import { moduleFootprint, jointCount, type Connection } from './connections';

export const PRINT_BED = { width: 220, length: 220, height: 250, margin: 5, gap: 6 };
export type PrintPart = { id: string; label: string; kind: 'module'; width: number; length: number; height: number; tile?: Tile };
export type Placement = PrintPart & { x: number; y: number; rotated: boolean; placedWidth: number; placedLength: number };
export type PrintPlate = { index: number; parts: Placement[] };
type Rect = { x: number; y: number; width: number; length: number };
type WorkingPlate = PrintPlate & { free: Rect[] };
const EPS = 1e-7;

export function printParts(tiles: Tile[], s: Settings, c: Connection): PrintPart[] {
 return tiles.map(tile => ({ id: `module-${tile.index+1}`, label: `Module ${String(tile.index+1).padStart(2,'0')}`, kind: 'module', ...moduleFootprint(tile,s,c), height: s.height, tile }));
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
/** MaxRects best-short-side packing, with 90° rotations and a fixed safety border. */
export function packPlates(parts: PrintPart[]): PrintPlate[] {
 const bed=PRINT_BED,plates:WorkingPlate[]=[];
 const ordered=[...parts].sort((a,b)=>Math.max(b.width,b.length)-Math.max(a.width,a.length)||b.width*b.length-a.width*a.length||a.id.localeCompare(b.id,undefined,{numeric:true}));
 for(const part of ordered){
  if(![part.width,part.length,part.height].every(n=>Number.isFinite(n)&&n>0)||part.height>bed.height)throw new Error(`${part.label} has invalid print dimensions.`);
  if(Math.min(part.width,part.length)>Math.min(bed.width,bed.length)-2*bed.margin+EPS||Math.max(part.width,part.length)>Math.max(bed.width,bed.length)-2*bed.margin+EPS)throw new Error(`${part.label} does not fit the Ender 3 Pro bed.`);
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
export function planPlates(tiles: Tile[],s: Settings,c: Connection): PrintPlate[]{ return packPlates(printParts(tiles,s,c)); }
function escapeXML(s:string):string{return s.replace(/[<>&"']/g,x=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[x]!));}
function format(n:number):string { return Number(n.toFixed(6)).toString(); }
export function placedGeometry(part:Placement,s:Settings,c:Connection):THREE.BufferGeometry{
 if(!part.tile)throw new Error('A printable module needs its tray geometry.');
 const g=tileGeometry(part.tile,s,c);
 if(part.rotated){g.rotateZ(Math.PI/2);g.translate(part.length,0,0);}
 g.translate(part.x,part.y,0);return g;
}

/** Core 3MF with independent named objects. Coordinates are baked to preserve nesting. */
export function plate3MF(plate:PrintPlate,s:Settings,c:Connection):Uint8Array{
 const objects=plate.parts.map((part,index)=>{
  const g=placedGeometry(part,s,c),p=g.getAttribute('position'),vertices:string[]=[],triangles:string[]=[],vertexMap=new Map<string,number>();
  for(let i=0;i<p.count;i+=3){const ids:number[]=[];
   for(let j=0;j<3;j++){
    const xyz=[p.getX(i+j),p.getY(i+j),p.getZ(i+j)].map(format),key=xyz.join(' ');let id=vertexMap.get(key);
    if(id===undefined){id=vertexMap.size;vertexMap.set(key,id);vertices.push(`<vertex x="${xyz[0]}" y="${xyz[1]}" z="${xyz[2]}"/>`);}ids.push(id);
   }
   triangles.push(`<triangle v1="${ids[0]}" v2="${ids[1]}" v3="${ids[2]}"/>`);
  }
  g.dispose();return `<object id="${index+1}" type="model" name="${escapeXML(part.label)}"><mesh><vertices>${vertices.join('')}</vertices><triangles>${triangles.join('')}</triangles></mesh></object>`;
 });
 const xml=`<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">Slotly — Plate ${plate.index+1}</metadata><metadata name="Application">Slotly</metadata><metadata name="Description">Ender 3 Pro 220 x 220 mm. Pre-arranged with 5 mm edge margin and 6 mm between parts. Select your printer and filament profile before slicing.</metadata><resources>${objects.join('')}</resources><build>${plate.parts.map((_,i)=>`<item objectid="${i+1}"/>`).join('')}</build></model>`;
 return zipSync({
  '[Content_Types].xml':strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
  '_rels/.rels':strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
  '3D/3dmodel.model':strToU8(xml)
 });
}
/** A combined STL preserves the same arrangement for slicers without 3MF support. */
export function plateSTL(plate:PrintPlate,s:Settings,c:Connection):Uint8Array{
 const geometries=plate.parts.map(part=>placedGeometry(part,s,c));
 const count=geometries.reduce((n,g)=>n+g.getAttribute('position').count/3,0),bytes=new Uint8Array(84+50*count),view=new DataView(bytes.buffer);
 new TextEncoder().encodeInto(`Slotly | arranged plate ${plate.index+1} | millimeters`,bytes.subarray(0,80));view.setUint32(80,count,true);
 let facet=0;const a=new THREE.Vector3(),b=new THREE.Vector3(),d=new THREE.Vector3(),n=new THREE.Vector3();
 for(const g of geometries){const p=g.getAttribute('position');for(let i=0;i<p.count;i+=3){a.fromBufferAttribute(p,i);b.fromBufferAttribute(p,i+1);d.fromBufferAttribute(p,i+2);n.subVectors(b,a).cross(new THREE.Vector3().subVectors(d,a)).normalize();let offset=84+facet++*50;for(const value of [...n.toArray(),...a.toArray(),...b.toArray(),...d.toArray()]){view.setFloat32(offset,value,true);offset+=4;}}g.dispose();}
 return bytes;
}
/** Draw the actual exported mesh from above, including floors, compartment walls and integrated joints. */
export function plateSVG(plate:PrintPlate,s:Settings,c:Connection,caption=true):string{
 const bed=PRINT_BED;
 const drawings=plate.parts.map(part=>{
  const geometry=placedGeometry(part,s,c),positions=geometry.getAttribute('position');
  const floors:string[]=[],walls:string[]=[];
  let labelX=part.x+part.placedWidth/2,labelY=bed.length-part.y-part.placedLength/2,largestFloor=0;
  for(let i=0;i<positions.count;i+=3){
   const ax=positions.getX(i),ay=positions.getY(i),az=positions.getZ(i);
   const bx=positions.getX(i+1),by=positions.getY(i+1),bz=positions.getZ(i+1);
   const cx=positions.getX(i+2),cy=positions.getY(i+2),cz=positions.getZ(i+2);
   // Vertical faces disappear in a true top view; bottom faces face away.
   const area=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
   if(area<=EPS||Math.abs(az-bz)>1e-4||Math.abs(az-cz)>1e-4)continue;
   const path=`M${format(ax)},${format(bed.length-ay)}L${format(bx)},${format(bed.length-by)}L${format(cx)},${format(bed.length-cy)}Z`;
   if(Math.abs(az-part.height)<1e-4)walls.push(path);
   else{
    floors.push(path);
    if(area>largestFloor){largestFloor=area;labelX=(ax+bx+cx)/3;labelY=bed.length-(ay+by+cy)/3;}
   }
  }
  geometry.dispose();
  const description=part.tile?`${part.label}: ${part.tile.layout.columns} columns, ${part.tile.layout.rows} rows${part.tile.layout.columns===2?`, ${part.tile.layout.split}% column split`:''}`:part.label;
  return `<g data-part-id="${escapeXML(part.id)}"><title>${escapeXML(description)}</title><path data-surface="floor" d="${floors.join('')}" fill="#e5ebdc"/><path data-surface="walls" d="${walls.join('')}" fill="#789266"/>${`<text x="${format(labelX)}" y="${format(labelY)}" font-size="6" font-family="sans-serif" text-anchor="middle" dominant-baseline="middle" fill="#6d805e">${String(part.tile!.index+1).padStart(2,'0')}</text>`}</g>`;
 }).join('');
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${bed.width} ${bed.length+(caption?30:0)}"><title>Slotly plate ${plate.index+1} — actual model top view</title><rect width="${bed.width}" height="${bed.length}" rx="3" fill="#f0f3e9"/><rect x="${bed.margin}" y="${bed.margin}" width="${bed.width-2*bed.margin}" height="${bed.length-2*bed.margin}" fill="none" stroke="#b7c4a6" stroke-dasharray="3 3"/>${drawings}${caption?`<text x="${bed.width/2}" y="${bed.length+17}" font-size="9" font-family="sans-serif" text-anchor="middle" fill="#647653">Plate ${plate.index+1} · ${plate.parts.length} ${plate.parts.length===1?'part':'parts'} · Ender 3 Pro</text>`:''}</svg>`;
}

export function printPack(plates:PrintPlate[],tiles:Tile[],s:Settings,c:Connection,project:unknown):Uint8Array{
 const files:Record<string,Uint8Array>={};
 for(const plate of plates){const name=`plate-${String(plate.index+1).padStart(2,'0')}`;
  files[`plates/${name}.3mf`]=plate3MF(plate,s,c);
  files[`optional-plate-stls/${name}.stl`]=plateSTL(plate,s,c);
  files[`layouts/${name}.svg`]=strToU8(plateSVG(plate,s,c));
 }
 files['project.slotly.json']=strToU8(JSON.stringify(project,null,2));
 files['plate-manifest.json']=strToU8(JSON.stringify({printer:'Ender 3 Pro',units:'millimeters',bed:PRINT_BED,plateCount:plates.length,moduleCount:tiles.length,connection:c,jointCount:jointCount(tiles,c),plates:plates.map(p=>({plate:p.index+1,file:`plates/plate-${String(p.index+1).padStart(2,'0')}.3mf`,parts:p.parts.map(({tile,...part})=>({...part,moduleIndex:tile?tile.index+1:undefined}))}))},null,2));
 files['START-HERE.txt']=strToU8(`SLOTLY — Automatically arranged print plates\n\n${plates.length} plates for your Ender 3 Pro. All measurements are millimeters.\n\n1. Open ONE file from plates/ in PrusaSlicer. Its complete modules, including integrated joints, are already arranged.\n2. Select your Ender 3 Pro printer profile and the filament/print settings you use.\n3. Slice and print. Repeat for the remaining plate files. No manual nesting is needed.\n\n3MF files contain positioned individual objects, not machine-specific G-code or slicer presets.\nKeep their existing arrangement. Do not open all plates together on one bed.\nEach complete tray is printed in one piece, with no gluing required.\n\nPRINT BED AND CLEARANCES\nBed: ${PRINT_BED.width} x ${PRINT_BED.length} x ${PRINT_BED.height} mm.\nEdge margin: ${PRINT_BED.margin} mm. Minimum distance between parts: ${PRINT_BED.gap} mm.\nPrint layers normally (all objects together); do not enable sequential object-by-object printing.\nA brim up to 2 mm leaves room between parts. Check brim, skirt, purge line, and your physical bed clips before printing.\n\nWHAT IS IN THIS PACK\nplates/: Recommended 3MF files, one already-arranged print plate per file.\noptional-plate-stls/: The same arrangements as combined STL files, as an alternative.\nUse either a plate's 3MF or its STL, not both: both contain the same parts.\nlayouts/: Visual bed maps showing each plate's modules, compartments, and joints.\nplate-manifest.json: Every part, plate assignment, position, rotation, and footprint.\nproject.slotly.json: Reopen the editable design in Slotly.\n\nPLATE CONTENTS\n${plates.map(p=>`Plate ${p.index+1}: ${p.parts.filter(x=>x.kind==='module').map(x=>x.label).join(', ')}`).join('\n')}\n\nDRAWER\nInside: ${s.width} x ${s.length} x ${s.drawerHeight} mm.\nOrganizer height including base: ${s.height} mm. Walls: ${s.wall} mm. Base: ${s.base} mm.\nEdge clearance: ${s.clearance} mm per side. Module gap in the drawer: ${s.gap} mm.\n${c.type==='none'?'Connections: none. Place the finished trays side by side.':`Connections: ${c.type==='dovetail'?'vertical slide-fit dovetails':'straight tongue-and-slot joints'} printed directly into the trays. No separate connector pieces. Lower a neighboring tray vertically so its receivers slide over the tabs. Work from the front-left corner across each row, then continue with the next row; assemble outside the drawer if needed. Dovetails resist sideways separation; straight tongues provide alignment and can pull apart sideways. Joint width: ${c.width} mm; depth: ${c.depth} mm; clearance: ${c.tolerance} mm; ${c.count} per shared edge. Receiver pockets keep a solid inner wall. Print a pair of modules first to check fit for your printer. These are Slotly joints, not replicas of the Printables Catch-All connectors.`}\n\nDisplay color does not affect geometry. Select your actual filament in PrusaSlicer.\nUse PrusaSlicer for actual material use and print time.\n`);
 return zipSync(files);
}
