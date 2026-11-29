import * as THREE from 'three';
import polygonClipping from 'polygon-clipping';
import { checkWarp, dividerPositions, flareOf, flareWarp, isFlared, type Settings, type Side, type Tile } from './geometry';
import { bedLimits, defaultPrinter, type Printer } from './printers';

type Point = [number, number];
type Ring = Point[];
type Polygon = Ring[];
export type Connection = { type: 'none' | 'dovetail' | 'tongue'; width: number; depth: number; tolerance: number; count: number };
export const defaultConnection: Connection = { type: 'none', width: 12, depth: 4, tolerance: 0.2, count: 2 };
export function normalizeConnection(value: unknown): Connection {
 const v=value as Partial<Connection>|undefined;
 if(!v||!['none','dovetail','tongue'].includes(String(v.type))||v.type==='none')return {...defaultConnection};
 return {type:v.type!,width:v.width??12,depth:v.depth??4,tolerance:v.tolerance??0.2,count:v.count??2};
}
/** Joint minimums that protect printability; upper bounds come from the per-module fit checks. */
export const JOINT_LIMITS = { width: { min: 6 }, depth: { min: 2 }, tolerance: { min: 0.1 }, count: { min: 1 } };
/** Floor left between a leaning wall's base and the nearest joint wall, mm. */
export const FLARE_JOINT_GAP = 1;
/** Browser preview limit (computational, not a design constraint). */
export const MAX_MODULES = 2000;
/** Per-axis footprint limits. On a rectangular bed the long side runs along whichever drawer axis needs fewer modules. */
export function axisLimits(s: Settings,p: Printer=defaultPrinter,c?: Connection):{x:number;y:number} {
 const {short,long}=bedLimits(p),a=Math.min(s.maxTile,long),b=Math.min(s.maxTile,short);
 if(!(a>b))return {x:a,y:a};
 const joint=c&&c.type!=='none'?c.depth+s.gap:0,w=s.width-2*s.clearance,l=s.length-2*s.clearance,n=(size:number,cap:number)=>Math.ceil((size+s.gap)/(cap-joint+s.gap));
 const xLong=n(w,a)*n(l,b),yLong=n(w,b)*n(l,a);
 return xLong<yLong||xLong===yLong&&w>=l?{x:a,y:b}:{x:b,y:a};
}
/** Balanced module grid, computed without building tiles. maxWidth/maxLength are module body limits (footprint minus joint). */
export function moduleGrid(s: Settings,c?: Connection,p: Printer=defaultPrinter) {
 const lim=axisLimits(s,p,c),joint=c&&c.type!=='none'?c.depth+s.gap:0,bx=lim.x-joint,by=lim.y-joint,w=s.width-2*s.clearance,l=s.length-2*s.clearance;
 const columns=Math.ceil((w+s.gap)/(bx+s.gap)),rows=Math.ceil((l+s.gap)/(by+s.gap));
 return {columns,rows,width:(w-(columns-1)*s.gap)/columns,length:(l-(rows-1)*s.gap)/rows,maxWidth:bx,maxLength:by};
}
export function gridErrors(s: Settings,c?: Connection,p: Printer=defaultPrinter): string[] {
 const g=moduleGrid(s,c,p),count=g.columns*g.rows,n=(x:number)=>x.toLocaleString('en-US');
 if(!(count<=MAX_MODULES))return [`This drawer would need ${Number.isFinite(count)?n(count):'too many'} modules, more than the ${n(MAX_MODULES)} the browser preview can handle. Raise the maximum tile size or choose a printer with a larger bed.`];
 if(!(g.width>=20&&g.length>=20))return ['Modules would be smaller than 20 mm. Raise the maximum tile size or reduce the module gap.'];
 return [];
}
export function connectionErrors(s: Settings,c: Connection,tiles: Tile[]=[],p: Printer=defaultPrinter): string[] {
 const lim=axisLimits(s,p,c);
 for(const t of tiles){const f=moduleFootprint(t,s,c);if(f.width>lim.x+1e-7||f.length>lim.y+1e-7)return [`A module${c.type==='none'?'':' including its joint'} exceeds your ${p.name}'s print limit. Reduce its custom width or length.`];}
 if(c.type==='none')return [];
 if(!['dovetail','tongue'].includes(c.type))return ['Choose a supported connection type.'];
 if(![c.width,c.depth,c.tolerance,c.count].every(Number.isFinite))return ['Enter valid joint dimensions.'];
 const L=JOINT_LIMITS;
 if(c.width<L.width.min||c.depth<L.depth.min||c.tolerance<L.tolerance.min||!Number.isInteger(c.count)||c.count<L.count.min)return [`Use a joint width of at least ${L.width.min} mm, depth of at least ${L.depth.min} mm, at least ${L.tolerance.min} mm fit clearance, and a whole number of joints per edge.`];
 if(Math.min(lim.x,lim.y)-c.depth-s.gap<20)return ['Increase the maximum tile size to leave room for the integrated joints.'];
 const grid=gridErrors(s,c,p);if(grid.length)return grid;
 const slope=c.type==='dovetail'?c.width*0.15/c.depth:0;
 const socketHalf=c.width/2+slope*c.tolerance+c.tolerance*Math.sqrt(1+slope*slope);
 for(const t of tiles){
  const e=t.edges;
  if(((e?.left||e?.right)&&t.length/(c.count+1)<socketHalf*2+2*s.wall+1)||((e?.front||e?.back)&&t.width/(c.count+1)<socketHalf*2+2*s.wall+1))return ['These joints are too wide for a module edge. Reduce joint width or count, or increase module size.'];
  const firstColumn=dividerPositions(t,'x')[0]??t.width,firstRow=dividerPositions(t,'y')[0]??t.length;
  if(e?.left&&firstColumn<c.depth+c.tolerance+2*s.wall+2||e?.front&&firstRow<c.depth+c.tolerance+2*s.wall+2)return ['A receiver needs more room inside its compartment. Reduce joint depth or compartment divisions.'];
  // Sockets on two receiving edges must not meet and cut off the tray corner.
  const reach=c.depth+c.tolerance+s.wall;
  if(e?.left&&e?.front&&t.length/(c.count+1)-socketHalf<reach&&t.width/(c.count+1)-socketHalf<reach)return ['Joints meet at a module corner. Reduce joint width, depth or count, or increase module size.'];
  // Joints keep vertical walls: a leaning wall's base must stop short of every joint feature along its axis.
  const f=flareOf(t,s);
  if(isFlared(f)){
   const clear=(side:Side,distance:number)=>!f.lean[side]||distance-f.wall(side)-f.inset>=FLARE_JOINT_GAP-1e-9;
   const jx=t.width/(c.count+1)-socketHalf-s.wall,jy=t.length/(c.count+1)-socketHalf-s.wall;
   if((e?.front||e?.back)&&!(clear('left',jx)&&clear('right',jx))||(e?.left||e?.right)&&!(clear('front',jy)&&clear('back',jy))||e?.left&&t.layout.columns===1&&!clear('right',t.width-reach)||e?.front&&t.layout.rows===1&&!clear('back',t.length-reach))return ['A flared wall would run into a joint. Reduce the flare or height, or the joint width, count or depth.'];
  }
 }
 return [];
}
export function jointCount(tiles:Tile[],c:Connection):number {
 return c.type==='none'?0:tiles.reduce((n,t)=>n+c.count*(Number(!!t.edges?.right)+Number(!!t.edges?.back)),0);
}
export function moduleFootprint(tile:Tile,s:Settings,c:Connection=defaultConnection){
 const extension=c.type==='none'?0:s.gap+c.depth;
 return {width:tile.width+(tile.edges?.right?extension:0),length:tile.length+(tile.edges?.back?extension:0)};
}
const rect=(x0:number,y0:number,x1:number,y1:number):Polygon=>[[[x0,y0],[x1,y0],[x1,y1],[x0,y1]]];
function openRing(ring:Ring):Ring {
 const points=ring.slice(0,-1).map(([x,y])=>[x,y] as Point);
 return points;
}
function intervals(size:number,lo:number,hi:number,wall:number,centers:number[]):[number,number][] {
 return Array.from({length:centers.length+1},(_,i)=>[i===0?lo:centers[i-1]+wall/2,i===centers.length?size-hi:centers[i]-wall/2]);
}
/** Exact 2D boundary with solid tabs and recessed receivers, plus sealed bin interiors. */
export function connectedContours(tile:Tile,s:Settings,c:Connection):{outer:Ring;holes:Ring[]} {
 const male:Polygon[]=[],female:Polygon[]=[],keepouts:Polygon[]=[];
 const neck=c.type==='dovetail'?c.width*0.7:c.width;
 const slope=(c.width-neck)/(2*c.depth);
 const sideClearance=c.tolerance*Math.sqrt(1+slope*slope),tipHalf=neck/2+slope*(c.depth+c.tolerance)+sideClearance;
 const epsilon=0.01;
 for(const side of ['left','right','front','back'] as const){
  if(!tile.edges?.[side])continue;
  const vertical=side==='left'||side==='right',positive=side==='right'||side==='back';
  const span=vertical?tile.length:tile.width;
  const map=(u:number,v:number):Point=>vertical?[positive?tile.width+u:u,v]:[v,positive?tile.length+u:u];
  for(let i=1;i<=c.count;i++){
   const center=span*i/(c.count+1);
   if(positive){
    const shape:Ring=[[-epsilon,center-neck/2],[s.gap,center-neck/2],[s.gap+c.depth,center-c.width/2],[s.gap+c.depth,center+c.width/2],[s.gap,center+neck/2],[-epsilon,center+neck/2]].map(([u,v])=>map(u,v));
    male.push([shape]);
   }else{
    const mouthHalf=neck/2-slope*epsilon+sideClearance;
    female.push([[map(-epsilon,center-mouthHalf),map(c.depth+c.tolerance,center-tipHalf),map(c.depth+c.tolerance,center+tipHalf),map(-epsilon,center+mouthHalf)]]);
    // Leave the chosen wall thickness behind and beside every socket.
    keepouts.push(vertical?rect(-epsilon,center-tipHalf-s.wall,c.depth+c.tolerance+s.wall,center+tipHalf+s.wall):rect(center-tipHalf-s.wall,-epsilon,center+tipHalf+s.wall,c.depth+c.tolerance+s.wall));
   }
  }
 }
 let footprint=polygonClipping.union(rect(0,0,tile.width,tile.length),...male);
 if(female.length)footprint=polygonClipping.difference(footprint,...female);
 if(footprint.length!==1||footprint[0].length!==1)throw new Error('The integrated joint must remain part of one tray.');
 const holes:Ring[]=[];
 const f=flareOf(tile,s);
 for(const [x0,x1] of intervals(tile.width,f.wall('left'),f.wall('right'),s.wall,dividerPositions(tile,'x')))for(const [y0,y1] of intervals(tile.length,f.wall('front'),f.wall('back'),s.wall,dividerPositions(tile,'y'))){
  const interior=keepouts.length?polygonClipping.difference(rect(x0,y0,x1,y1),...keepouts):polygonClipping.union(rect(x0,y0,x1,y1));
  for(const p of interior){if(p.length!==1)throw new Error('A joint receiver created an unsupported interior island.');holes.push(openRing(p[0]));}
 }
 return {outer:openRing(footprint[0][0]),holes};
}
/** A single closed mesh: solid floor, perimeter, compartments and integral joints. Leaning perimeter walls warp the base and floor outlines; the top stays exact. */
export function connectedTrayGeometry(tile:Tile,s:Settings,c:Connection):THREE.BufferGeometry {
 const {outer,holes}=connectedContours(tile,s,c),positions:number[]=[];
 const triangle=(a:Point,b:Point,d:Point,z:number,up:boolean)=>{
  const cross=(b[0]-a[0])*(d[1]-a[1])-(b[1]-a[1])*(d[0]-a[0]);
  if((cross>0)!==up)[b,d]=[d,b];
  positions.push(a[0],a[1],z,b[0],b[1],z,d[0],d[1],z);
 };
 const cap=(contour:Ring,voids:Ring[],z:number,up:boolean)=>{
  const vectors=contour.map(p=>new THREE.Vector2(...p)),voidVectors=voids.map(r=>r.map(p=>new THREE.Vector2(...p)));
  const vertices=[...contour,...voids.flat()];
  for(const face of THREE.ShapeUtils.triangulateShape(vectors,voidVectors)){
   const corners=face.map(i=>vertices[i]);
   const area=(corners[1][0]-corners[0][0])*(corners[2][1]-corners[0][1])-(corners[1][1]-corners[0][1])*(corners[2][0]-corners[0][0]);
   if(Math.abs(area)<1e-9)continue;
   const boundary:Point[]=[];
   for(let i=0;i<3;i++){
    const a=corners[i],b=corners[(i+1)%3],dx=b[0]-a[0],dy=b[1]-a[1],length2=dx*dx+dy*dy;
    boundary.push(a);
    const points=vertices.map(p=>({p,t:((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length2})).filter(({p,t})=>t>1e-8&&t<1-1e-8&&Math.abs((p[0]-a[0])*dy-(p[1]-a[1])*dx)<1e-7).sort((x,y)=>x.t-y.t);
    for(const {p} of points)if(Math.hypot(p[0]-boundary[boundary.length-1][0],p[1]-boundary[boundary.length-1][1])>1e-7)boundary.push(p);
   }
   if(boundary.length===3)triangle(corners[0],corners[1],corners[2],z,up);
   else{
    // Earcut can omit collinear hole vertices. Restore them on both adjacent
    // triangles so wall and cap edges match exactly, with no T-junctions.
    const center:Point=[corners.reduce((n,p)=>n+p[0],0)/3,corners.reduce((n,p)=>n+p[1],0)/3];
    for(let i=0;i<boundary.length;i++)triangle(center,boundary[i],boundary[(i+1)%boundary.length],z,up);
   }
  }
 };
 // Lower and upper rings share vertex order; the lower one may be warped by the flare.
 const sides=(lower:Ring,upper:Ring,low:number,high:number,inward:boolean)=>{
  const area=upper.reduce((n,p,i)=>{const q=upper[(i+1)%upper.length];return n+p[0]*q[1]-q[0]*p[1];},0),flip=(area>0)!==!inward;
  const lo=flip?[...lower].reverse():lower,hi=flip?[...upper].reverse():upper;
  for(let i=0;i<lo.length;i++){
   const j=(i+1)%lo.length,a=lo[i],b=lo[j],A=hi[i],B=hi[j];
   positions.push(a[0],a[1],low,b[0],b[1],low,B[0],B[1],high,a[0],a[1],low,B[0],B[1],high,A[0],A[1],high);
  }
 };
 const warp=flareWarp(tile,s);
 if(warp){const all=[outer,...holes].flat();checkWarp(warp,all.map(p=>p[0]),all.map(p=>p[1]));}
 const at=(ring:Ring,z:number):Ring=>warp?ring.map(([x,y])=>warp(x,y,z)):ring;
 const base=at(outer,0);
 cap(base,[],0,false);cap(outer,holes,s.height,true);sides(base,outer,0,s.height,false);
 for(const hole of holes){const floor=at(hole,s.base);cap(floor,[],s.base,true);sides(floor,hole,s.base,s.height,true);}
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.computeVertexNormals();return geometry;
}
