import polygonClipping from 'polygon-clipping';
import { dividerPositions, flareOf, isFlared, type Settings, type Side, type Tile } from './geometry';
import { jointFinishError } from './finish';
import { bedLimits, defaultPrinter, type Printer } from './printers';

type Point = [number, number];
type Ring = Point[];
type Polygon = Ring[];
export type Connection = { type: 'none' | 'dovetail' | 'tongue'; width: number; depth: number; tolerance: number; count: number };
/** No joints: also what a saved design without any means, so it must stay as it is. */
export const defaultConnection: Connection = { type: 'none', width: 12, depth: 4, tolerance: 0.2, count: 2 };
/** What a new design starts with, and what Connect trays switches on. */
export const startConnection: Connection = { ...defaultConnection, type: 'dovetail', count: 1 };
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
export function axisLimits(s: Settings,p: Printer=defaultPrinter,c?: Connection,openDepth=0):{x:number;y:number} {
 const {short,long}=bedLimits(p),a=Math.min(s.maxTile,long),b=Math.min(s.maxTile,short);
 if(!(a>b))return {x:a,y:a};
 const closedExt=c&&c.type!=='none'?c.depth+s.gap:0,openExt=openDepth>0?openDepth+s.gap:0,joint=Math.max(closedExt,openExt);
 const w=s.width-2*s.clearance,l=s.length-2*s.clearance,n=(size:number,cap:number)=>Math.ceil((size+s.gap)/(cap-joint+s.gap));
 const xLong=n(w,a)*n(l,b),yLong=n(w,b)*n(l,a);
 return xLong<yLong||xLong===yLong&&w>=l?{x:a,y:b}:{x:b,y:a};
}
/** Balanced module grid, computed without building tiles. maxWidth/maxLength are module body limits (footprint minus joint). */
export function moduleGrid(s: Settings,c?: Connection,p: Printer=defaultPrinter,openDepth=0) {
 const lim=axisLimits(s,p,c,openDepth),closedExt=c&&c.type!=='none'?c.depth+s.gap:0,openExt=openDepth>0?openDepth+s.gap:0,joint=Math.max(closedExt,openExt);
 const bx=lim.x-joint,by=lim.y-joint,w=s.width-2*s.clearance,l=s.length-2*s.clearance;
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
 // Only once every joint fits: the edge finish around them (corner radius, foot chamfer at the receivers).
 for(const t of tiles){const finish=jointFinishError(t,s,c);if(finish)return [finish];}
 return [];
}
export function jointCount(tiles:Tile[],c:Connection):number {
 return c.type==='none'?0:tiles.reduce((n,t)=>n+c.count*(Number(!!t.edges?.right&&!t.openEdges?.right)+Number(!!t.edges?.back&&!t.openEdges?.back)),0);
}
export function openSeamCount(tiles:Tile[]):number {
 return tiles.reduce((n,t)=>n+Number(!!t.openEdges?.right)+Number(!!t.openEdges?.back),0);
}
export function moduleFootprint(tile:Tile,s:Settings,c:Connection=defaultConnection,openDepth=0){
 const closedExt=c.type==='none'?0:s.gap+c.depth,openExt=s.gap+(openDepth>0?openDepth:6);
 const rightExt=tile.openEdges?.right?openExt:tile.edges?.right?closedExt:0;
 const backExt=tile.openEdges?.back?openExt:tile.edges?.back?closedExt:0;
 return {width:tile.width+rightExt,length:tile.length+backExt};
}
const rect=(x0:number,y0:number,x1:number,y1:number):Polygon=>[[[x0,y0],[x1,y0],[x1,y1],[x0,y1]]];
function openRing(ring:Ring):Ring {
 const points=ring.slice(0,-1).map(([x,y])=>[x,y] as Point);
 return points;
}
function intervals(size:number,lo:number,hi:number,wall:number,centers:number[]):[number,number][] {
 return Array.from({length:centers.length+1},(_,i)=>[i===0?lo:centers[i-1]+wall/2,i===centers.length?size-hi:centers[i]-wall/2]);
}
/**
 * 45° tip bevel cut off the two outer corners of a male tab (dovetail or tongue), mm.
 * Eliminates acute-corner FDM bulging and clears the finite nozzle radius inside female corners.
 */
export function jointTipChamfer(width: number, depth: number): number {
 return Math.min(0.8, depth * 0.22, width * 0.12);
}

/** 2D (u, v) polygon for a male joint tab with chamfered outer tips, centered at v = center. */
export function maleJointPolygon(
 center: number,
 neck: number,
 head: number,
 depth: number,
 gap: number,
 eps: number,
): Point[] {
 const slope = (head - neck) / (2 * depth);
 const ch = jointTipChamfer(head, depth);
 const u0 = gap + depth - ch;
 const vFlank = neck / 2 + slope * (depth - ch);
 const vEnd = Math.max(0.4, vFlank - ch);
 return [
  [-eps, center - neck / 2],
  [gap, center - neck / 2],
  [u0, center - vFlank],
  [gap + depth, center - vEnd],
  [gap + depth, center + vEnd],
  [u0, center + vFlank],
  [gap, center + neck / 2],
  [-eps, center + neck / 2],
 ];
}

/** 2D (u, v) polygon for a female joint receiver socket. */
export function femaleJointPolygon(
 center: number,
 neck: number,
 head: number,
 depth: number,
 tolerance: number,
 eps: number,
): Point[] {
 const slope = (head - neck) / (2 * depth);
 const sideClr = tolerance * Math.sqrt(1 + slope * slope);
 const tipHalf = neck / 2 + slope * (depth + tolerance) + sideClr;
 const mouthAtEps = neck / 2 - slope * eps + sideClr;
 return [
  [-eps, center - mouthAtEps],
  [depth + tolerance, center - tipHalf],
  [depth + tolerance, center + tipHalf],
  [-eps, center + mouthAtEps],
 ];
}

/** Exact 2D boundary (sharp, before the edge finish) with solid tabs and recessed receivers, plus sealed bin interiors. */
export function connectedContours(tile:Tile,s:Settings,c:Connection):{outer:Ring;holes:Ring[]} {
 const male:Polygon[]=[],female:Polygon[]=[],keepouts:Polygon[]=[];
 const neck=c.type==='dovetail'?c.width*0.7:c.width;
 const slope=(c.width-neck)/(2*c.depth);
 const sideClearance=c.tolerance*Math.sqrt(1+slope*slope),tipHalf=neck/2+slope*(c.depth+c.tolerance)+sideClearance;
 const epsilon=0.01;
 for(const side of ['left','right','front','back'] as const){
  if(!tile.edges?.[side]||c.type==='none')continue;
  const vertical=side==='left'||side==='right',positive=side==='right'||side==='back';
  const span=vertical?tile.length:tile.width;
  const map=(u:number,v:number):Point=>vertical?[positive?tile.width+u:u,v]:[v,positive?tile.length+u:u];
  for(let i=1;i<=c.count;i++){
   const center=span*i/(c.count+1);
   if(positive){
    male.push([maleJointPolygon(center,neck,c.width,c.depth,s.gap,epsilon).map(([u,v])=>map(u,v))]);
   }else{
    female.push([femaleJointPolygon(center,neck,c.width,c.depth,c.tolerance,epsilon).map(([u,v])=>map(u,v))]);
    // Leave the chosen wall thickness behind and beside every socket.
    keepouts.push(vertical?rect(-epsilon,center-tipHalf-s.wall,c.depth+c.tolerance+s.wall,center+tipHalf+s.wall):rect(center-tipHalf-s.wall,-epsilon,center+tipHalf+s.wall,c.depth+c.tolerance+s.wall));
   }
  }
 }
 if(!male.length&&!female.length&&!keepouts.length){
  // No joints: plain rectangles, no clipping needed.
  const f=flareOf(tile,s),holes:Ring[]=[];
  for(const [x0,x1] of intervals(tile.width,f.wall('left'),f.wall('right'),s.wall,dividerPositions(tile,'x')))for(const [y0,y1] of intervals(tile.length,f.wall('front'),f.wall('back'),s.wall,dividerPositions(tile,'y')))holes.push([[x0,y0],[x1,y0],[x1,y1],[x0,y1]]);
  return {outer:[[0,0],[tile.width,0],[tile.width,tile.length],[0,tile.length]],holes};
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
