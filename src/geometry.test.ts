import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { defaults, makeTiles, tileGeometry, tileVolume, validate, binarySTL, layoutFits } from './geometry';
import { clipGeometry, clipCount, connectionErrors, defaultConnection } from './connections';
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
test('bridge clips are watertight, bridge-down and sized for adjacent walls',()=>{
 const c={...defaultConnection,type:'custom' as const};assert.deepEqual(connectionErrors(defaults,c),[]);const g=clipGeometry(defaults,c);inspect(g);g.computeBoundingBox();const b=g.boundingBox!;assert.equal(b.min.z,0);assert.ok(Math.abs(b.max.x-(2*defaults.wall+defaults.gap+2*c.tolerance+2*c.thickness))<0.001);assert.ok(Math.abs(b.max.z-(c.depth+c.thickness))<0.001);assert.equal(clipCount(makeTiles(defaults)),14);
});
test('invalid inputs block geometry/export, narrow compartments are flagged',()=>{
 for(const s of [{...defaults,width:NaN},{...defaults,height:90},{...defaults,maxTile:220},{...defaults,wall:0.2},{...defaults,base:0}]){assert.ok(validate(s).length);assert.equal(makeTiles(s).length,0);}
 const s={...defaults,width:30,length:30,wall:5};const tile=makeTiles(s)[0];assert.equal(layoutFits({...tile,layout:{columns:6,rows:6,split:50}},s),false);
 assert.ok(connectionErrors({...defaults,height:8},{...defaultConnection,type:'bridge'}).length);
});
test('custom module sizing preserves coverage, print limits, and geometry',()=>{
 const s={...defaults,columnWidths:[180,147.4,147.4],rowLengths:[200,195.4]};assert.deepEqual(validate(s),[]);const tiles=makeTiles(s);assert.equal(tiles.length,6);assert.equal(tiles[0].width,180);assert.equal(tiles[1].width,147.4);assert.ok(Math.abs(tiles[5].x+tiles[5].width-(s.width-s.clearance))<1e-7);assert.ok(Math.abs(tiles[5].y+tiles[5].length-(s.length-s.clearance))<1e-7);tiles.forEach(t=>inspect(tileGeometry(t,s)));
 assert.ok(validate({...s,columnWidths:[250,100,124.8]}).length);assert.ok(validate({...s,rowLengths:[100,100]}).length);
});
test('malformed imported settings are rejected',()=>{
 assert.ok(validate({} as typeof defaults).length);assert.ok(validate({...defaults,width:undefined} as unknown as typeof defaults).length);assert.ok(validate({...defaults,columnWidths:'not an array'} as unknown as typeof defaults).length);
});
