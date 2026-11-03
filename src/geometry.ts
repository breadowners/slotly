import * as THREE from 'three';
import { connectedTrayGeometry, connectionErrors, type Connection } from './connections';

export type Settings = {
  width: number; length: number; drawerHeight: number; height: number;
  wall: number; base: number; clearance: number; gap: number; maxTile: number;
  columnWidths?: number[]; rowLengths?: number[];
};
export type Layout = { columns: number; rows: number; split: number };
export type Tile = { id: string; index: number; row: number; column: number; x: number; y: number; width: number; length: number; layout: Layout; edges?: {left:boolean;right:boolean;front:boolean;back:boolean} };
export const defaults: Settings = { width: 480, length: 400, drawerHeight: 80, height: 45, wall: 1.6, base: 1.2, clearance: 2, gap: 0.6, maxTile: 210 };
export const defaultLayout: Layout = { columns: 1, rows: 2, split: 50 };
export function validate(s: Settings): string[] {
  const errors: string[] = [];
  if (!s || typeof s !== 'object' || Object.keys(defaults).some(k => !Number.isFinite(s[k as keyof Settings]))) return ['Enter a valid number in every field.'];
  if (s.width < 30 || s.width > 2000 || s.length < 30 || s.length > 2000) errors.push('Drawer width and length must be between 30 and 2,000 mm.');
  if (s.drawerHeight < 10 || s.drawerHeight > 1000) errors.push('Drawer height must be between 10 and 1,000 mm.');
  if (s.height < 5 || s.height > Math.min(s.drawerHeight - 1, 250)) errors.push('Organizer height must be at least 5 mm, below the drawer height, and no more than 250 mm.');
  if (s.wall < 0.8 || s.wall > 5) errors.push('Wall thickness must be between 0.8 and 5 mm.');
  if (s.base < 0.6 || s.base > 5 || s.base >= s.height) errors.push('Base thickness must be between 0.6 and 5 mm and below the organizer height.');
  if (s.clearance < 0 || s.clearance > 10 || s.gap < 0 || s.gap > 3) errors.push('Edge clearance must be 0–10 mm and tile gap 0–3 mm.');
  if (s.maxTile < 30 || s.maxTile > 210) errors.push('Maximum tile size must be between 30 and 210 mm.');
  if (s.width - 2 * s.clearance < 20 || s.length - 2 * s.clearance < 20) errors.push('Allow at least 20 mm of usable space in each direction.');
  for(const [values,total] of [[s.columnWidths,s.width],[s.rowLengths,s.length]] as const){
    if(values!==undefined&&(!Array.isArray(values)||values.some(v=>!Number.isFinite(v)||v<20||v>s.maxTile)||Math.abs(values.reduce((a,b)=>a+b,0)+(values.length-1)*s.gap+2*s.clearance-total)>0.01)) errors.push('Custom module sizes must fill the drawer and stay within the print limit.');
  }
  return errors;
}
export function makeTiles(s: Settings, layouts: Record<string, Layout> = {}, connection?:Connection): Tile[] {
  if (validate(s).length || connection && connectionErrors(s,connection).length) return [];
  const w = s.width - 2 * s.clearance, l = s.length - 2 * s.clearance;
  const bodyLimit=s.maxTile-(connection&&connection.type!=='none'?connection.depth+s.gap:0);
  const cols = Math.ceil((w + s.gap) / (bodyLimit + s.gap));
  const rows = Math.ceil((l + s.gap) / (bodyLimit + s.gap));
  const tw = (w - (cols - 1) * s.gap) / cols, tl = (l - (rows - 1) * s.gap) / rows;
  const widths=s.columnWidths?.length===cols?s.columnWidths:Array(cols).fill(tw) as number[];
  const lengths=s.rowLengths?.length===rows?s.rowLengths:Array(rows).fill(tl) as number[];
  return Array.from({length: rows * cols}, (_, i) => {
    const row = Math.floor(i / cols), column = i % cols, id = `${row}-${column}`;
    const layout = layouts[id] || { columns: i === 1 || i === 5 ? 2 : 1, rows: i === 2 ? 1 : i === 4 ? 3 : 2, split: 50 };
    return { id, index: i, row, column, edges:{left:column>0,right:column<cols-1,front:row>0,back:row<rows-1}, width: widths[column], length: lengths[row], x: s.clearance + widths.slice(0,column).reduce((a,b)=>a+b,0) + column*s.gap, y: s.clearance + lengths.slice(0,row).reduce((a,b)=>a+b,0) + row*s.gap, layout };
  });
}
function axis(size: number, wall: number, count: number, split: number): number[] {
  const points = [0, wall, size - wall, size];
  for (let i = 1; i < count; i++) {
    const center = count === 2 ? size * split / 100 : size * i / count;
    points.push(center - wall / 2, center + wall / 2);
  }
  return [...new Set(points)].sort((a,b) => a-b);
}
/** A boundary-only grid mesh: floors and intersecting walls form one closed solid. */
export function tileGeometry(tile: Tile, s: Settings, connection?:Connection): THREE.BufferGeometry {
  if(connection&&connection.type!=='none')return connectedTrayGeometry(tile,s,connection);
  const xs = axis(tile.width, s.wall, tile.layout.columns, tile.layout.split);
  const ys = axis(tile.length, s.wall, tile.layout.rows, 50);
  const zs = [0, s.base, s.height];
  const nx=xs.length-1, ny=ys.length-1;
  const wallAt=(mid:number, size:number, count:number, split:number) => mid < s.wall || mid > size-s.wall || Array.from({length:count-1},(_,i)=> count===2 ? size*split/100 : size*(i+1)/count).some(p=>Math.abs(mid-p)<s.wall/2+1e-7);
  const solid=(x:number,y:number,z:number) => x>=0&&x<nx&&y>=0&&y<ny&&z>=0&&z<2&&(z===0||wallAt((xs[x]+xs[x+1])/2,tile.width,tile.layout.columns,tile.layout.split)||wallAt((ys[y]+ys[y+1])/2,tile.length,tile.layout.rows,50));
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
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.computeVertexNormals();
  return geometry;
}
export function tileVolume(tile:Tile,s:Settings,connection?:Connection):number {
  if(connection&&connection.type!=='none'){const g=tileGeometry(tile,s,connection),p=g.getAttribute('position');let volume=0;const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();for(let i=0;i<p.count;i+=3){a.fromBufferAttribute(p,i);b.fromBufferAttribute(p,i+1);c.fromBufferAttribute(p,i+2);volume+=a.dot(b.cross(c))/6;}g.dispose();return volume;}
  const innerW=tile.width-2*s.wall,innerL=tile.length-2*s.wall;
  const openArea=(innerW-(tile.layout.columns-1)*s.wall)*(innerL-(tile.layout.rows-1)*s.wall);
  return tile.width*tile.length*s.height-openArea*(s.height-s.base);
}
export function layoutFits(tile:Tile,s:Settings):boolean {
  const widths = tile.layout.columns===2 ? [tile.width*tile.layout.split/100,tile.width*(1-tile.layout.split/100)] : [tile.width/tile.layout.columns];
  return Math.min(...widths)>s.wall*2+2 && tile.length/tile.layout.rows>s.wall*2+2;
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
