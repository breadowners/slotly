import * as THREE from 'three';
import type { Settings, Tile } from './geometry';
export type Connection={type:'none'|'bridge'|'custom';width:number;thickness:number;depth:number;tolerance:number};
export const defaultConnection:Connection={type:'none',width:12,thickness:1.6,depth:12,tolerance:0.2};
export function connectionErrors(s:Settings,c:Connection):string[]{
 if(c.type==='none')return [];
 const errors:string[]=[];
 if(![c.width,c.thickness,c.depth,c.tolerance].every(Number.isFinite))return ['Enter valid connector dimensions.'];
 if(c.width<6||c.width>30||c.thickness<0.8||c.thickness>4||c.depth<4||c.depth>30||c.tolerance<0||c.tolerance>0.6)errors.push('Connector dimensions are outside their supported range.');
 if(c.depth>=s.height-s.base)errors.push('Clip grip depth must be less than the interior organizer height.');
 if(s.height+c.thickness>=s.drawerHeight)errors.push('Leave room above the organizer for the connector bridge.');
 return errors;
}
/** One-piece U clip, oriented bridge-down for support-free printing. */
export function clipGeometry(s:Settings,c:Connection):THREE.BufferGeometry{
 const cavity=2*s.wall+s.gap+2*c.tolerance,t=c.thickness;
 const shape=new THREE.Shape();
 shape.moveTo(0,0);shape.lineTo(cavity+2*t,0);shape.lineTo(cavity+2*t,c.depth+t);shape.lineTo(cavity+t,c.depth+t);shape.lineTo(cavity+t,t);shape.lineTo(t,t);shape.lineTo(t,c.depth+t);shape.lineTo(0,c.depth+t);shape.closePath();
 const g=new THREE.ExtrudeGeometry(shape,{depth:c.width,bevelEnabled:false,steps:1});
 // Extrusion runs along the connector width; cross-section height becomes Z.
 g.applyMatrix4(new THREE.Matrix4().set(1,0,0,0, 0,0,1,0, 0,1,0,0, 0,0,0,1));
 // Reflection reverses winding. Swap each triangle's last two vertices.
 const p=g.getAttribute('position');
 for(let i=0;i<p.count;i+=3){const b=new THREE.Vector3().fromBufferAttribute(p,i+1);p.setXYZ(i+1,p.getX(i+2),p.getY(i+2),p.getZ(i+2));p.setXYZ(i+2,b.x,b.y,b.z);}
 g.computeVertexNormals();return g;
}
export function clipCount(tiles:Tile[]):number{return tiles.reduce((n,t)=>n+2*tiles.filter(o=>(o.row===t.row&&o.column===t.column+1)||(o.column===t.column&&o.row===t.row+1)).length,0);}
export function geometrySTL(g:THREE.BufferGeometry):Uint8Array{
 const p=g.getAttribute('position'),count=p.count/3,bytes=new Uint8Array(84+50*count),v=new DataView(bytes.buffer);v.setUint32(80,count,true);
 const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3(),n=new THREE.Vector3();
 for(let i=0;i<count;i++){a.fromBufferAttribute(p,i*3);b.fromBufferAttribute(p,i*3+1);c.fromBufferAttribute(p,i*3+2);n.subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a)).normalize();let offset=84+i*50;for(const x of [...n.toArray(),...a.toArray(),...b.toArray(),...c.toArray()]){v.setFloat32(offset,x,true);offset+=4;}}
 g.dispose();return bytes;
}
