import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { defaults, makeTiles } from './geometry';
import { defaultConnection, clipCount } from './connections';
import { PRINT_BED, packPlates, planPlates, plate3MF, plateSTL, printPack, placedGeometry, type PrintPart, type PrintPlate } from './printing';
function checkPlates(plates:PrintPlate[],count:number){
 const parts=plates.flatMap(p=>p.parts);assert.equal(parts.length,count);assert.equal(new Set(parts.map(p=>p.id)).size,count);
 for(const plate of plates)for(let i=0;i<plate.parts.length;i++){
  const a=plate.parts[i];assert.ok(a.x>=5-1e-5&&a.y>=5-1e-5);assert.ok(a.x+a.placedWidth<=215+1e-5&&a.y+a.placedLength<=215+1e-5);assert.ok(a.height<=250);
  for(const b of plate.parts.slice(i+1))assert.ok(a.x+a.placedWidth+PRINT_BED.gap<=b.x+1e-5||b.x+b.placedWidth+PRINT_BED.gap<=a.x+1e-5||a.y+a.placedLength+PRINT_BED.gap<=b.y+1e-5||b.y+b.placedLength+PRINT_BED.gap<=a.y+1e-5,`${a.id} overlaps ${b.id} or violates spacing`);
 }
}
test('every tray and every optional clip is packed exactly once, with bed margins and spacing',()=>{
 for(const width of [80,180,400,480,1200])for(const length of [80,180,400,1100])for(const type of ['none','bridge'] as const){const s={...defaults,width,length},tiles=makeTiles(s),c={...defaultConnection,type},plates=planPlates(tiles,s,c);checkPlates(plates,tiles.length+(type==='none'?0:clipCount(tiles)));}
 const c={...defaultConnection,type:'bridge' as const},tiles=makeTiles(defaults),plates=planPlates(tiles,defaults,c);assert.equal(plates.length,6);assert.ok(plates.some(p=>p.parts.some(x=>x.kind==='clip')&&p.parts.some(x=>x.kind==='module')));
});
test('several complete small modules share one print plate',()=>{
 const s={...defaults,width:180,length:180,maxTile:85},tiles=makeTiles(s),plates=planPlates(tiles,s,defaultConnection);assert.equal(tiles.length,9);assert.ok(plates.length<tiles.length);checkPlates(plates,9);
});
test('packing uses 90 degree rotation when required to fit remaining space',()=>{
 const items:PrintPart[]=[{id:'a',label:'A',kind:'module',width:120,length:200,height:20},{id:'b',label:'B',kind:'module',width:190,length:80,height:20}];const plates=packPlates(items);assert.equal(plates.length,1);assert.equal(plates[0].parts[1].rotated,true);checkPlates(plates,2);
});
test('oversized, invalid and over-height parts are rejected',()=>{
 for(const dims of [{width:211,length:30,height:20},{width:20,length:20,height:251},{width:NaN,length:20,height:10},{width:0,length:20,height:10}])assert.throws(()=>packPlates([{id:'bad',label:'Bad',kind:'module',...dims}]));
 assert.deepEqual(packPlates([]),[]);
});
test('positioned mesh bounds follow the planned footprints and remain on the bed',()=>{
 const s={...defaults,width:180,length:180,maxTile:85},c={...defaultConnection,type:'bridge' as const},plates=planPlates(makeTiles(s),s,c);
 for(const plate of plates)for(const part of plate.parts){const g=placedGeometry(part,s,c);g.computeBoundingBox();const b=g.boundingBox!;assert.ok(Math.abs(b.min.x-part.x)<1e-4);assert.ok(Math.abs(b.min.y-part.y)<1e-4);assert.equal(b.min.z,0);assert.ok(Math.abs(b.max.x-(part.x+part.placedWidth))<1e-4);assert.ok(Math.abs(b.max.y-(part.y+part.placedLength))<1e-4);g.dispose();}
});
test('3MF packages contain named independent objects, millimeter units and positioned geometry',()=>{
 const s={...defaults,width:180,length:180,maxTile:85},c={...defaultConnection,type:'bridge' as const},plate=planPlates(makeTiles(s),s,c)[0];
 const zip=unzipSync(plate3MF(plate,s,c));assert.ok(zip['[Content_Types].xml']);assert.ok(zip['_rels/.rels']);const xml=strFromU8(zip['3D/3dmodel.model']);assert.ok(xml.includes('unit="millimeter"'));assert.equal([...xml.matchAll(/<object /g)].length,plate.parts.length);assert.equal([...xml.matchAll(/<item /g)].length,plate.parts.length);
 for(const p of plate.parts)assert.ok(xml.includes(`name="${p.label}"`));
 const vertices=[...xml.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/g)];assert.ok(vertices.length);for(const v of vertices){assert.ok(+v[1]>=5-1e-4&&+v[1]<=215+1e-4);assert.ok(+v[2]>=5-1e-4&&+v[2]<=215+1e-4);assert.ok(+v[3]>=0&&+v[3]<=250);}
 const stl=plateSTL(plate,s,c),v=new DataView(stl.buffer);assert.equal(stl.length,84+50*v.getUint32(80,true));
});
test('the print pack separates plates, includes all clip copies and provides alternate arranged STLs',()=>{
 const tiles=makeTiles(defaults),c={...defaultConnection,type:'bridge' as const},plates=planPlates(tiles,defaults,c),files=unzipSync(printPack(plates,tiles,defaults,c,{version:1,settings:defaults}));
 assert.equal(Object.keys(files).filter(n=>n.endsWith('.3mf')).length,plates.length);assert.equal(Object.keys(files).filter(n=>n.endsWith('.stl')).length,plates.length);
 const manifest=JSON.parse(strFromU8(files['plate-manifest.json']));assert.equal(manifest.clipCount,14);assert.equal(manifest.plates.flatMap((p:any)=>p.parts).length,20);assert.equal(manifest.plateCount,6);assert.ok(strFromU8(files['START-HERE.txt']).includes('No manual nesting is needed.'));
});
