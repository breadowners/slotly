import * as THREE from 'three';
import polygonClipping from 'polygon-clipping';
import type { Settings, Tile } from './geometry';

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
export function connectionErrors(s: Settings,c: Connection,tiles: Tile[]=[]): string[] {
 if(c.type==='none')return [];
 if(!['dovetail','tongue'].includes(c.type))return ['Choose a supported connection type.'];
 if(![c.width,c.depth,c.tolerance,c.count].every(Number.isFinite))return ['Enter valid joint dimensions.'];
 if(c.width<6||c.width>24||c.depth<2||c.depth>8||c.tolerance<0.1||c.tolerance>0.6||!Number.isInteger(c.count)||c.count<1||c.count>3)return ['Use a 6–24 mm joint width, 2–8 mm depth, 0.1–0.6 mm fit clearance, and 1–3 joints per edge.'];
 if(s.maxTile-c.depth-s.gap<20)return ['Increase the maximum tile size to leave room for the integrated joints.'];
 const slope=c.type==='dovetail'?c.width*0.15/c.depth:0;
 const socketHalf=c.width/2+slope*c.tolerance+c.tolerance*Math.sqrt(1+slope*slope);
 for(const t of tiles){
  const e=t.edges;
  const footprint=moduleFootprint(t,s,c);
  if(footprint.width>s.maxTile+1e-7||footprint.length>s.maxTile+1e-7)return ['A module including its joint exceeds the print limit. Reduce its custom width or length.'];
  if(((e?.left||e?.right)&&t.length/(c.count+1)<socketHalf*2+2*s.wall+1)||((e?.front||e?.back)&&t.width/(c.count+1)<socketHalf*2+2*s.wall+1))return ['These joints are too wide for a module edge. Reduce joint width or count, or increase module size.'];
  const firstColumn=t.layout.columns===2?t.width*t.layout.split/100:t.width/t.layout.columns;
  const firstRow=t.length/t.layout.rows;
  if(e?.left&&firstColumn<c.depth+c.tolerance+2*s.wall+2||e?.front&&firstRow<c.depth+c.tolerance+2*s.wall+2)return ['A receiver needs more room inside its compartment. Reduce joint depth or compartment divisions.'];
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
function intervals(size:number,wall:number,count:number,split:number):[number,number][] {
 const dividers=Array.from({length:count-1},(_,i)=>count===2?size*split/100:size*(i+1)/count);
 return Array.from({length:count},(_,i)=>[i===0?wall:dividers[i-1]+wall/2,i===count-1?size-wall:dividers[i]-wall/2]);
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
 for(const [x0,x1] of intervals(tile.width,s.wall,tile.layout.columns,tile.layout.split))for(const [y0,y1] of intervals(tile.length,s.wall,tile.layout.rows,50)){
  const interior=keepouts.length?polygonClipping.difference(rect(x0,y0,x1,y1),...keepouts):polygonClipping.union(rect(x0,y0,x1,y1));
  for(const p of interior){if(p.length!==1)throw new Error('A joint receiver created an unsupported interior island.');holes.push(openRing(p[0]));}
 }
 return {outer:openRing(footprint[0][0]),holes};
}
/** A single closed mesh: solid floor, perimeter, compartments and integral joints. */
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
 const sides=(ring:Ring,low:number,high:number,inward:boolean)=>{
  const area=ring.reduce((n,p,i)=>{const q=ring[(i+1)%ring.length];return n+p[0]*q[1]-q[0]*p[1];},0);
  const ordered=(area>0)!==!inward?[...ring].reverse():ring;
  for(let i=0;i<ordered.length;i++){
   const a=ordered[i],b=ordered[(i+1)%ordered.length];
   positions.push(a[0],a[1],low,b[0],b[1],low,b[0],b[1],high,a[0],a[1],low,b[0],b[1],high,a[0],a[1],high);
  }
 };
 cap(outer,[],0,false);cap(outer,holes,s.height,true);sides(outer,0,s.height,false);
 for(const hole of holes){cap(hole,[],s.base,true);sides(hole,s.base,s.height,true);}
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.computeVertexNormals();return geometry;
}
