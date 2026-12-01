import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { defaults, makeTiles } from './geometry';
import { defaultConnection, jointCount } from './connections';
import { PRINT_BED, packPlates, planPlates, plate3MF, plateSTL, plateSVG, printPack, placedGeometry, type PrintPart, type PrintPlate } from './printing';
function checkPlates(plates:PrintPlate[],count:number){
 const parts=plates.flatMap(p=>p.parts);assert.equal(parts.length,count);assert.equal(new Set(parts.map(p=>p.id)).size,count);
 for(const plate of plates)for(let i=0;i<plate.parts.length;i++){
  const a=plate.parts[i];assert.ok(a.x>=5-1e-5&&a.y>=5-1e-5);assert.ok(a.x+a.placedWidth<=215+1e-5&&a.y+a.placedLength<=215+1e-5);assert.ok(a.height<=250);
  for(const b of plate.parts.slice(i+1))assert.ok(a.x+a.placedWidth+PRINT_BED.gap<=b.x+1e-5||b.x+b.placedWidth+PRINT_BED.gap<=a.x+1e-5||a.y+a.placedLength+PRINT_BED.gap<=b.y+1e-5||b.y+b.placedLength+PRINT_BED.gap<=a.y+1e-5,`${a.id} overlaps ${b.id} or violates spacing`);
 }
}
test('every tray and integrated joint is packed exactly once, with bed margins and spacing',()=>{
 for(const width of [80,180,400,480,1200])for(const length of [80,180,400,1100])for(const type of ['none','dovetail','tongue'] as const){const s={...defaults,width,length},c={...defaultConnection,type},tiles=makeTiles(s,{},c),plates=planPlates(tiles,s,c);checkPlates(plates,tiles.length);}
 const c={...defaultConnection,type:'dovetail' as const},tiles=makeTiles(defaults,{},c),plates=planPlates(tiles,defaults,c);assert.equal(plates.length,6);assert.ok(plates.every(p=>p.parts.every(x=>x.kind==='module')));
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
 const s={...defaults,width:180,length:180,maxTile:85},c={...defaultConnection,type:'dovetail' as const},plates=planPlates(makeTiles(s,{},c),s,c);
 for(const plate of plates)for(const part of plate.parts){const g=placedGeometry(part,s,c);g.computeBoundingBox();const b=g.boundingBox!;assert.ok(Math.abs(b.min.x-part.x)<1e-4);assert.ok(Math.abs(b.min.y-part.y)<1e-4);assert.equal(b.min.z,0);assert.ok(Math.abs(b.max.x-(part.x+part.placedWidth))<1e-4);assert.ok(Math.abs(b.max.y-(part.y+part.placedLength))<1e-4);g.dispose();}
});
test('3MF packages contain named independent objects, millimeter units and positioned geometry',()=>{
 const s={...defaults,width:180,length:180,maxTile:85},c={...defaultConnection,type:'dovetail' as const},plate=planPlates(makeTiles(s,{},c),s,c)[0];
 const zip=unzipSync(plate3MF(plate,s,c));assert.ok(zip['[Content_Types].xml']);assert.ok(zip['_rels/.rels']);const xml=strFromU8(zip['3D/3dmodel.model']);assert.ok(xml.includes('unit="millimeter"'));assert.equal([...xml.matchAll(/<object /g)].length,plate.parts.length);assert.equal([...xml.matchAll(/<item /g)].length,plate.parts.length);
 for(const p of plate.parts)assert.ok(xml.includes(`name="${p.label}"`));
 const vertices=[...xml.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/g)];assert.ok(vertices.length);for(const v of vertices){assert.ok(+v[1]>=5-1e-4&&+v[1]<=215+1e-4);assert.ok(+v[2]>=5-1e-4&&+v[2]<=215+1e-4);assert.ok(+v[3]>=0&&+v[3]<=250);}
 const stl=plateSTL(plate,s,c),v=new DataView(stl.buffer);assert.equal(stl.length,84+50*v.getUint32(80,true));
});
test('the print pack separates plates, includes integral joints without extra connector pieces and provides alternate arranged STLs',()=>{
 const c={...defaultConnection,type:'dovetail' as const},tiles=makeTiles(defaults,{},c),plates=planPlates(tiles,defaults,c),files=unzipSync(printPack(plates,tiles,defaults,c,{version:1,settings:defaults}));
 assert.equal(Object.keys(files).filter(n=>n.endsWith('.3mf')).length,plates.length);assert.equal(Object.keys(files).filter(n=>n.endsWith('.stl')).length,plates.length);
 const manifest=JSON.parse(strFromU8(files['plate-manifest.json']));assert.equal(manifest.jointCount,14);assert.equal(manifest.plates.flatMap((p:any)=>p.parts).length,6);assert.equal(manifest.clipCount,undefined);assert.equal(manifest.plateCount,6);assert.ok(strFromU8(files['START-HERE.txt']).includes('No manual nesting is needed.'));
});
/** A surface's path as closed loops ("M x,y L x,y … Z" each). */
function surfaceTriangles(svg:string,surface:'floor'|'walls'){
 const path=svg.match(new RegExp(`data-surface="${surface}" d="([^"]*)"`))?.[1];assert.ok(path,`${surface} surface is present`);
 return path.split('Z').filter(Boolean).map(loop=>loop.slice(1).split('L').map(q=>q.split(',').map(Number)));
}
/** Nonzero winding, as the SVG fills the path. */
function covers(loops:number[][][],x:number,y:number){
 let w=0;
 for(const l of loops)for(let i=0;i<l.length;i++){const [ax,ay]=l[i],[bx,by]=l[(i+1)%l.length],c=(bx-ax)*(y-ay)-(by-ay)*(x-ax);if(ay<=y&&by>y&&c>0)w++;else if(ay>y&&by<=y&&c<0)w--;}
 return w!==0;
}
test('plate previews show actual dividers and custom splits in the exported orientation',()=>{
 const tile={...makeTiles(defaults)[0],layout:{columns:2,rows:3,split:30}};
 for(const rotated of [false,true]){
  const part={...packPlates([{id:'module-1',label:'Module 01',kind:'module' as const,width:tile.width,length:tile.length,height:defaults.height,tile}])[0].parts[0],rotated,x:5,y:5,placedWidth:rotated?tile.length:tile.width,placedLength:rotated?tile.width:tile.length};
  const svg=plateSVG({index:0,parts:[part]},defaults,defaultConnection),walls=surfaceTriangles(svg,'walls'),floor=surfaceTriangles(svg,'floor');
  const point=(x:number,y:number)=>[part.x+(rotated?tile.length-y:x),220-part.y-(rotated?x:y)];
  for(const [x,y] of [[0.8,20],[tile.width*0.3,tile.length/6],[tile.width*0.7,tile.length/3],[tile.width*0.7,tile.length*2/3]]){
   const [px,py]=point(x,y);assert.ok(covers(walls,px,py),`A real wall at ${x},${y} is visible (rotation ${rotated})`);assert.equal(covers(floor,px,py),false);
  }
  for(const [x,y] of [[tile.width*0.15,tile.length/6],[tile.width*0.5,tile.length/6],[tile.width*0.7,tile.length/2]]){
   const [px,py]=point(x,y);assert.ok(covers(floor,px,py),'The actual compartment floor is visible');assert.equal(covers(walls,px,py),false);
  }
  assert.ok(svg.includes('2 columns, 3 rows, 30% column split'));
 }
});
test('equal-size modules with different compartments have different preview shapes',()=>{
 const tiles=makeTiles(defaults),plates=planPlates(tiles,defaults,defaultConnection);
 const wallPaths=plates.map(p=>plateSVG(p,defaults,defaultConnection).match(/data-surface="walls" d="([^"]*)"/)![1]);
 assert.notEqual(wallPaths[0],wallPaths[1],'Two compartments and four compartments look different');
 assert.notEqual(wallPaths[0],wallPaths[2],'Two compartments and an open tray look different');
 assert.notEqual(wallPaths[0],wallPaths[4],'Two compartments and three compartments look different');
});
test('downloaded SVG plans use the same actual model drawing as the on-screen preview',()=>{
 const c={...defaultConnection,type:'dovetail' as const},tiles=makeTiles(defaults,{},c),plates=planPlates(tiles,defaults,c),files=unzipSync(printPack(plates,tiles,defaults,c,{}));
 for(const p of plates){const svg=strFromU8(files[`layouts/plate-${String(p.index+1).padStart(2,'0')}.svg`]);assert.equal(svg,plateSVG(p,defaults,c));const screen=plateSVG(p,defaults,c,false);assert.deepEqual([...svg.matchAll(/<path [^>]+/g)].map(m=>m[0]),[...screen.matchAll(/<path [^>]+/g)].map(m=>m[0]));}
 assert.equal([...plateSVG(plates[0],defaults,c).matchAll(/data-part-id=/g)].length,plates[0].parts.length);assert.equal(jointCount(tiles,c),14);
});
