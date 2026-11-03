import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import polygonClipping from 'polygon-clipping';
import { defaults, makeTiles, tileGeometry, tileVolume, validate, binarySTL, layoutFits } from './geometry';
import { connectionErrors, defaultConnection, moduleFootprint, normalizeConnection, jointCount, connectedContours } from './connections';
function inspect(g:THREE.BufferGeometry){
 const p=g.getAttribute('position'),edges=new Map<string,number>(),directed=new Map<string,number>();let volume=0;
 const point=(i:number)=>[p.getX(i),p.getY(i),p.getZ(i)];const key=(v:number[])=>v.map(n=>n.toFixed(4)).join(',');
 for(let i=0;i<p.count;i+=3){const [a,b,c]=[point(i),point(i+1),point(i+2)];volume+=new THREE.Vector3(...a).dot(new THREE.Vector3(...b).cross(new THREE.Vector3(...c)))/6;
 for(const [u,v] of [[a,b],[b,c],[c,a]]){const ku=key(u),kv=key(v);assert.notEqual(ku,kv,'No degenerate edge');const edge=[ku,kv].sort().join('|');edges.set(edge,(edges.get(edge)||0)+1);directed.set(edge,(directed.get(edge)||0)+(ku<kv?1:-1));}}
 for(const [e,n] of edges){assert.equal(n,2,`Watertight edge ${e}`);assert.equal(directed.get(e),0,'Consistent outward winding');}
 assert.ok(volume>0,'Positive solid volume');return volume;
}
test('drawer coverage and bed limits, including decimal and large dimensions',()=>{
 for(const width of [30,219.9,420,480,2000])for(const length of [30,210,400,2000]){
 const s={...defaults,width,length};const tiles=makeTiles(s);assert.ok(tiles.length);tiles.forEach(t=>{assert.ok(t.width<=210);assert.ok(t.length<=210);assert.ok(t.x>=s.clearance);assert.ok(t.y>=s.clearance);assert.ok(t.x+t.width<=s.width-s.clearance+1e-7);assert.ok(t.y+t.length<=s.length-s.clearance+1e-7);});
 const row=tiles.filter(t=>t.row===0);assert.ok(Math.abs(row.reduce((n,t)=>n+t.width,0)+(row.length-1)*s.gap-(width-2*s.clearance))<1e-7);
 }
});
test('every partition layout is a single watertight, correctly oriented solid with expected volume',()=>{
 const tile=makeTiles(defaults)[0];for(let columns=1;columns<=6;columns++)for(let rows=1;rows<=6;rows++)for(const split of [20,50,80]){
 const t={...tile,layout:{columns,rows,split}};assert.ok(layoutFits(t,defaults));const g=tileGeometry(t,defaults);const actual=inspect(g);assert.ok(Math.abs(actual-tileVolume(t,defaults))/actual<0.00001);g.dispose();
 }
});
test('STL byte count, units, bounds and print orientation',()=>{
 const tile=makeTiles(defaults)[0],bytes=binarySTL(tile,defaults),view=new DataView(bytes.buffer);const count=view.getUint32(80,true);assert.equal(bytes.length,84+count*50);const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
 for(let i=0;i<count;i++)for(let k=0;k<3;k++)for(let a=0;a<3;a++){const n=view.getFloat32(84+i*50+12+k*12+a*4,true);min[a]=Math.min(min[a],n);max[a]=Math.max(max[a],n);}
 assert.deepEqual(min,[0,0,0]);assert.ok(Math.abs(max[0]-tile.width)<0.001);assert.ok(Math.abs(max[1]-tile.length)<0.001);assert.equal(max[2],defaults.height);
});
test('integrated dovetail and tongue joints form single watertight tray meshes',()=>{
 for(const type of ['dovetail','tongue'] as const){const c={...defaultConnection,type},tiles=makeTiles(defaults,{},c);assert.deepEqual(connectionErrors(defaults,c,tiles),[]);assert.equal(jointCount(tiles,c),14);
  for(const tile of tiles)for(const columns of [1,2,3,6])for(const rows of [1,2,3,6]){
   const t={...tile,layout:{columns,rows,split:30}},g=tileGeometry(t,defaults,c);inspect(g);g.computeBoundingBox();const b=g.boundingBox!,foot=moduleFootprint(t,defaults,c);assert.equal(b.min.x,0);assert.equal(b.min.y,0);assert.equal(b.min.z,0);assert.ok(Math.abs(b.max.x-foot.width)<0.001);assert.ok(Math.abs(b.max.y-foot.length)<0.001);assert.equal(b.max.z,defaults.height);g.dispose();
  }
 }
});
test('old saved connections migrate to none and integrated joint parameters are validated',()=>{
 assert.equal(normalizeConnection({type:'bridge',depth:12}).type,'none');assert.equal(normalizeConnection({type:'custom'}).type,'none');assert.equal(normalizeConnection({type:'dovetail',width:16}).width,16);
 assert.ok(connectionErrors(defaults,{...defaultConnection,type:'dovetail',depth:NaN}).length);assert.ok(connectionErrors(defaults,{...defaultConnection,type:'tongue',count:4}).length);
});
test('invalid inputs block geometry/export, narrow compartments are flagged',()=>{
 for(const s of [{...defaults,width:NaN},{...defaults,height:90},{...defaults,maxTile:220},{...defaults,wall:0.2},{...defaults,base:0}]){assert.ok(validate(s).length);assert.equal(makeTiles(s).length,0);}
 const s={...defaults,width:30,length:30,wall:5};const tile=makeTiles(s)[0];assert.equal(layoutFits({...tile,layout:{columns:6,rows:6,split:50}},s),false);
 assert.ok(connectionErrors(defaults,{...defaultConnection,type:'dovetail',depth:10}).length);
});
test('custom module sizing preserves coverage, print limits, and geometry',()=>{
 const s={...defaults,columnWidths:[180,147.4,147.4],rowLengths:[200,195.4]};assert.deepEqual(validate(s),[]);const tiles=makeTiles(s);assert.equal(tiles.length,6);assert.equal(tiles[0].width,180);assert.equal(tiles[1].width,147.4);assert.ok(Math.abs(tiles[5].x+tiles[5].width-(s.width-s.clearance))<1e-7);assert.ok(Math.abs(tiles[5].y+tiles[5].length-(s.length-s.clearance))<1e-7);tiles.forEach(t=>inspect(tileGeometry(t,s)));
 assert.ok(validate({...s,columnWidths:[250,100,124.8]}).length);assert.ok(validate({...s,rowLengths:[100,100]}).length);
});
test('malformed imported settings are rejected',()=>{
 assert.ok(validate({} as typeof defaults).length);assert.ok(validate({...defaults,width:undefined} as unknown as typeof defaults).length);assert.ok(validate({...defaults,columnWidths:'not an array'} as unknown as typeof defaults).length);
});
function polygonArea(polygons:number[][][][]):number{return polygons.reduce((sum,p)=>sum+p.reduce((area,ring)=>area+ring.reduce((n,a,i)=>{const b=ring[(i+1)%ring.length];return n+(a[0]*b[1]-b[0]*a[1])/2;},0),0),0);}
test('neighboring integral joints mate with clearance, and dovetails resist sideways separation',()=>{
 for(const type of ['dovetail','tongue'] as const){
  const c={...defaultConnection,type},tiles=makeTiles(defaults,{},c);
  const shape=(t:typeof tiles[number],dx=0,dy=0)=>[connectedContours(t,defaults,c).outer.map(([x,y])=>[x+t.x+dx,y+t.y+dy] as [number,number])];
  for(const t of tiles)for(const next of tiles.filter(n=>(n.row===t.row&&n.column===t.column+1)||(n.column===t.column&&n.row===t.row+1))){
   assert.ok(Math.abs(polygonArea(polygonClipping.intersection(shape(t),shape(next))))<1e-6,'Assembled tabs fit inside adjacent sockets without collisions');
  }
  const left=tiles[0],right=tiles[1],area=polygonArea(polygonClipping.intersection(shape(left),shape(right,0.75,0)));
  if(type==='dovetail')assert.ok(area>0.01,'A dovetail head is retained by the narrower socket mouth');else assert.ok(Math.abs(area)<1e-6,'Straight tongues can pull apart sideways');
 }
});
test('receiver pockets preserve solid interior walls, including custom compartments',()=>{
 const c={...defaultConnection,type:'dovetail' as const,depth:8,width:24,tolerance:0.6};
 const tiles=makeTiles(defaults,{},c);
 const pointDistance=(p:number[],a:number[],b:number[])=>{const dx=b[0]-a[0],dy=b[1]-a[1],u=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy)));return Math.hypot(p[0]-a[0]-u*dx,p[1]-a[1]-u*dy);};
 for(const t of tiles){const {outer,holes}=connectedContours({...t,layout:{columns:2,rows:3,split:30}},defaults,c);
  for(const hole of holes){assert.ok(Math.abs(polygonArea(polygonClipping.difference([hole],[outer])))<1e-6,'Every compartment is enclosed by the outer shape');
   let distance=Infinity;
   for(let i=0;i<outer.length;i++)for(let j=0;j<hole.length;j++){const a=outer[i],b=outer[(i+1)%outer.length],p=hole[j],q=hole[(j+1)%hole.length];distance=Math.min(distance,pointDistance(p,a,b),pointDistance(q,a,b),pointDistance(a,p,q),pointDistance(b,p,q));}
   assert.ok(distance>=defaults.wall-1e-5,`Socket leaves at least ${defaults.wall} mm of sealed wall; got ${distance}`);
  }
 }
});
test('connected tiles remain within the print limit and drawer boundary even at the bed-size threshold',()=>{
 for(const type of ['dovetail','tongue'] as const)for(const width of [210,420,480,650]){
  const c={...defaultConnection,type,depth:8},s={...defaults,width},tiles=makeTiles(s,{},c);assert.deepEqual(connectionErrors(s,c,tiles),[]);
  for(const t of tiles){const f=moduleFootprint(t,s,c);assert.ok(f.width<=210+1e-7&&f.length<=210+1e-7);assert.ok(t.x+f.width<=s.width-s.clearance+1e-7);assert.ok(t.y+f.length<=s.length-s.clearance+1e-7);}
 }
 const c={...defaultConnection,type:'dovetail' as const},s={...defaults,columnWidths:[210,132.4,132.4]};assert.ok(connectionErrors(s,c,makeTiles(s,{},c)).length,'Oversized imported custom tiles are blocked before packing');
});
