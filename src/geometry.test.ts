import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import polygonClipping from 'polygon-clipping';
import { defaults, makeTiles, tileGeometry, tileVolume, validate, binarySTL, layoutFits, layoutIssue, dividerFractions, dividerPositions, dividerRange, clampDivider, withDivider, withDivisions, withoutDivider, normalizeLayout } from './geometry';
import { PROJECT_VERSION, parseProject, serializeProject } from './project';
import { defaultPrinter } from './printers';
import { planPlates, plateSVG } from './printing';
import { connectionErrors, defaultConnection, moduleFootprint, normalizeConnection, jointCount, connectedContours } from './connections';
import { SHARP } from './finish';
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
 assert.ok(connectionErrors(defaults,{...defaultConnection,type:'dovetail',depth:NaN}).length);assert.ok(connectionErrors(defaults,{...defaultConnection,type:'tongue',count:1.5}).length);assert.ok(connectionErrors(defaults,{...defaultConnection,type:'tongue',count:0}).length);assert.ok(connectionErrors(defaults,{...defaultConnection,type:'tongue',tolerance:0.05}).length);
 const big={...defaults,width:710,length:710,maxTile:350},xl={id:'prusaxl',name:'Prusa XL',width:360,length:360,height:360},eight={...defaultConnection,type:'dovetail' as const,count:8},tiles=makeTiles(big,{},eight,xl);assert.deepEqual(connectionErrors(big,eight,tiles,xl),[],'Joint count is limited only by edge room');
 const loose={...defaultConnection,type:'tongue' as const,tolerance:3},looseTiles=makeTiles(defaults,{},loose);assert.deepEqual(connectionErrors(defaults,loose,looseTiles),[]);for(const t of looseTiles)inspect(tileGeometry(t,defaults,loose));
 assert.ok(connectionErrors(defaults,{...defaultConnection,type:'tongue',count:30},makeTiles(defaults,{},{...defaultConnection,type:'tongue',count:30})).length,'Too many joints for the edge');assert.ok(connectionErrors(defaults,{...defaultConnection,type:'tongue',width:5}).length);
});
test('invalid inputs block geometry/export, narrow compartments are flagged',()=>{
 for(const s of [{...defaults,width:NaN},{...defaults,height:90},{...defaults,maxTile:220},{...defaults,wall:0.2},{...defaults,base:0}]){assert.ok(validate(s).length);assert.equal(makeTiles(s).length,0);}
 const s={...defaults,width:30,length:30,wall:5};const tile=makeTiles(s)[0];assert.equal(layoutFits({...tile,layout:{columns:6,rows:6,split:50}},s),false);
 assert.ok(connectionErrors(defaults,{...defaultConnection,type:'dovetail',depth:195}).length,'Joints must leave a 20 mm module body');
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
test('loosened joint bounds still produce single watertight trays whenever the fit checks pass',()=>{
 let checked=0,rejected=0;
 for(const type of ['dovetail','tongue'] as const)for(const width of [6,20,36])for(const depth of [2,9,16])for(const tolerance of [0.1,1])for(const count of [1,3,6])for(const size of [{width:150,length:120,maxTile:60},{width:480,length:400,maxTile:210}]){
  const s={...defaults,...size},c={...defaultConnection,type,width,depth,tolerance,count},tiles=makeTiles(s,{},c);
  if(!tiles.length||connectionErrors(s,c,tiles).length){rejected++;continue;}
  for(const t of tiles.filter(t=>t.edges?.left&&t.edges?.front).slice(0,1).concat(tiles[0]))for(const layout of [{columns:1,rows:1,split:50},{columns:3,rows:2,split:50}]){
   const tile={...t,layout};if(!layoutFits(tile,s)||connectionErrors(s,c,[tile]).length)continue;
   const g=tileGeometry(tile,s,c);inspect(g);g.dispose();checked++;
  }
 }
 assert.ok(checked>50&&rejected>0,`checked ${checked}, rejected ${rejected}`);
});
test('joints that would cut off a module corner are rejected',()=>{
 const s={...defaults,width:100,length:100,maxTile:50},c={...defaultConnection,type:'dovetail' as const,width:6,depth:8,tolerance:0.1,count:2},tiles=makeTiles(s,{},c);
 const corner={...tiles.find(t=>t.edges?.left&&t.edges?.front)!,layout:{columns:1,rows:1,split:50}};
 assert.throws(()=>connectedContours(corner,s,c),'Without the check, two sockets isolate the corner');
 assert.match(connectionErrors(s,c,[corner]).join(' '),/module corner/);
});
test('walls thicker than 5 mm are accepted when compartments fit and flagged when they do not',()=>{
 const s={...defaults,wall:8};assert.deepEqual(validate(s),[]);const tile=makeTiles(s)[0];
 const fits={...tile,layout:{columns:1,rows:2,split:50}};assert.ok(layoutFits(fits,s));inspect(tileGeometry(fits,s));
 assert.equal(layoutFits({...tile,layout:{columns:12,rows:2,split:50}},s),false);
 assert.ok(validate({...defaults,wall:0.6}).length,'Two perimeters are the manufacturing minimum');
 assert.deepEqual(validate({...defaults,base:8,clearance:25,gap:6}),[],'No fixed caps on base, clearance or gap');
});
test('divider positions: legacy split, even spacing, custom fractions and clamped moves',()=>{
 assert.deepEqual(dividerFractions({columns:2,rows:1,split:30},'x'),[0.3],'Legacy 2-column split maps to xs');
 assert.deepEqual(dividerFractions({columns:4,rows:1,split:30},'x'),[0.25,0.5,0.75]);assert.deepEqual(dividerFractions({columns:1,rows:3},'y'),[1/3,2/3]);
 assert.deepEqual(dividerFractions({columns:3,rows:1,xs:[0.2,0.9]},'x'),[0.2,0.9]);assert.deepEqual(dividerFractions({columns:3,rows:1,xs:[0.2]},'x'),[1/3,2/3],'Mismatched xs fall back to even');
 const l=withDivider({columns:3,rows:2,split:50},'x',1,0.8);assert.deepEqual(l.xs,[1/3,0.8]);assert.equal(l.split,undefined);
 assert.ok(withDivider(l,'x',1,0.1).xs![1]>1/3,'A divider cannot pass its neighbor');assert.deepEqual(withDivider(l,'y',0,0.25).ys,[0.25]);
 assert.deepEqual(withDivisions(l,'x',4),{columns:4,rows:2},'Changing the count resets that axis to even');assert.deepEqual(withDivisions({...l,ys:[0.3]},'x',2).ys,[0.3]);
 assert.deepEqual(normalizeLayout({columns:2,rows:2,split:40,xs:[0.6],ys:[0.2,0.5]}),{columns:2,rows:2,xs:[0.6]});
 const tile={...makeTiles(defaults)[0],layout:{columns:3,rows:2,xs:[0.2,0.7]}};assert.deepEqual(dividerPositions(tile,'x').map(v=>+v.toFixed(6)),[0.2*tile.width,0.7*tile.width].map(v=>+v.toFixed(6)));
 for(const flare of [0,30])for(const index of [0,1]){
  const s={...defaults,flare},[lo,hi]=dividerRange(tile,s,'x',index);assert.ok(lo<hi);
  assert.ok(layoutFits({...tile,layout:withDivider(tile.layout,'x',index,lo)},s)&&layoutFits({...tile,layout:withDivider(tile.layout,'x',index,hi)},s),'Range ends fit');
  assert.equal(layoutFits({...tile,layout:withDivider(tile.layout,'x',index,lo-0.002)},s),false);assert.equal(layoutFits({...tile,layout:withDivider(tile.layout,'x',index,hi+0.002)},s),false);
  assert.equal(clampDivider(tile,s,'x',index,-1),lo);assert.equal(clampDivider(tile,s,'x',index,2),hi);
 }
});
test('free divider positions keep single watertight solids, with and without joints',()=>{
 const tiles=makeTiles(defaults);let checked=0;
 for(const xs of [[0.12],[0.5],[0.9],[0.1,0.15,0.6],[0.3,0.31,0.95]])for(const ys of [[],[0.2],[0.05,0.5,0.93]]){
  const tile={...tiles[4],layout:{columns:xs.length+1,rows:ys.length+1,xs,ys}};if(!layoutFits(tile,defaults))continue;
  const g=tileGeometry(tile,defaults),v=inspect(g);assert.ok(Math.abs(v-tileVolume(tile,defaults))/v<1e-5);g.dispose();
  for(const type of ['dovetail','tongue'] as const){const c={...defaultConnection,type},t={...makeTiles(defaults,{},c)[4],layout:tile.layout};if(connectionErrors(defaults,c,[t]).length)continue;inspect(tileGeometry(t,defaults,c));checked++;}
 }
 assert.ok(checked>10,`checked ${checked}`);
 assert.equal(layoutFits({...tiles[0],layout:{columns:2,rows:1,xs:[0.01]}},defaults),false,'Compartments keep the physical minimum opening');
 const c={...defaultConnection,type:'dovetail' as const},left=makeTiles(defaults,{},c).find(t=>t.edges?.left)!;
 assert.match(connectionErrors(defaults,c,[{...left,layout:{columns:2,rows:1,xs:[0.04]}}]).join(' '),/receiver needs more room/,'Receivers check the actual first column');
});
const baseBounds=(g:THREE.BufferGeometry)=>{const p=g.getAttribute('position'),b=[Infinity,-Infinity,Infinity,-Infinity];for(let i=0;i<p.count;i++)if(p.getZ(i)===0){b[0]=Math.min(b[0],p.getX(i));b[1]=Math.max(b[1],p.getX(i));b[2]=Math.min(b[2],p.getY(i));b[3]=Math.max(b[3],p.getY(i));}return b;};
test('perimeter flare: watertight sweep, unchanged top footprint and base inset of height·tanθ',()=>{
 let checked=0,rejected=0;
 const layouts=[{columns:1,rows:1},{columns:2,rows:3},{columns:3,rows:2,xs:[0.4,0.6],ys:[0.7]},{columns:6,rows:6},{columns:2,rows:2,xs:[0.75],ys:[0.3]}];
 for(const flare of [0,10,30,45])for(const type of ['none','dovetail','tongue'] as const)for(const size of [{},{width:150,length:120,maxTile:80}]){
  const s={...defaults,...size,flare,finish:SHARP},c={...defaultConnection,type},tiles=makeTiles(s,{},c);assert.ok(tiles.length);
  for(const tile of tiles)for(const layout of layouts){
   const t={...tile,layout},inset=s.height*Math.tan(flare*Math.PI/180);
   if(layoutIssue(t,s)||connectionErrors(s,c,[t]).length){rejected++;continue;}
   const g=tileGeometry(t,s,c),volume=inspect(g);g.computeBoundingBox();const box=g.boundingBox!,foot=moduleFootprint(t,s,c);
   assert.ok(Math.abs(box.min.x)<1e-4&&Math.abs(box.min.y)<1e-4&&box.min.z===0&&box.max.z===s.height,'Top footprint starts at the origin');
   assert.ok(Math.abs(box.max.x-foot.width)<1e-3&&Math.abs(box.max.y-foot.length)<1e-3,'Top footprint is unchanged');
   const [x0,x1,y0,y1]=baseBounds(g),e=t.edges!;
   if(type==='none'){assert.ok(Math.abs(x0-(e.left?0:inset))<1e-4&&Math.abs(x1-(t.width-(e.right?0:inset)))<1e-4&&Math.abs(y0-(e.front?0:inset))<1e-4&&Math.abs(y1-(t.length-(e.back?0:inset)))<1e-4,`Base inset ${inset}`);}
   else{if(!e.left)assert.ok(Math.abs(x0-inset)<1e-4);if(!e.front)assert.ok(Math.abs(y0-inset)<1e-4);if(!e.right)assert.ok(Math.abs(x1-(t.width-inset))<1e-4);if(!e.back)assert.ok(Math.abs(y1-(t.length-inset))<1e-4);}
   assert.ok(Math.abs(volume-tileVolume(t,s,c))/volume<1e-5);g.dispose();checked++;
  }
 }
 assert.ok(checked>300&&rejected>20,`checked ${checked}, rejected ${rejected}`);
});
test('flared walls keep their true thickness and an exact swept volume',()=>{
 // One leaning (left) wall: every horizontal section is the vertical tray shifted on that side.
 for(const flare of [10,30,45]){
  const s={...defaults,flare,finish:SHARP},tile={...makeTiles(defaults)[0],edges:{left:false,right:true,front:true,back:true},layout:{columns:1,rows:1}},t=Math.tan(flare*Math.PI/180),w=s.wall/Math.cos(flare*Math.PI/180);
  const {width:W,length:L}=tile,H=s.height,b=s.base,outer=L*(W*H-t*H*H/2),cavity=(L-2*s.wall)*((W-s.wall-w)*(H-b)-t*(H-b)**2/2);
  const g=tileGeometry(tile,s),v=inspect(g);assert.ok(Math.abs(v-(outer-cavity))/v<1e-5,`${v} vs ${outer-cavity}`);
  assert.ok(Math.abs(tileVolume(tile,s)-v)<1e-6);g.dispose();
 }
 const tile={...makeTiles(defaults)[0],layout:{columns:2,rows:2}},outer=(s:typeof defaults)=>{const g=tileGeometry(tile,s),[x0,x1,y0,y1]=baseBounds(g);g.dispose();return (x1-x0)*(y1-y0);};
 assert.ok(outer({...defaults,flare:10})<outer(defaults)&&outer({...defaults,flare:30})<outer({...defaults,flare:10}),'Base footprint shrinks as the flare grows');
});
test('flare limits: FDM overhang, base footprint, compartment floor and joints',()=>{
 for(const flare of [46,-1,NaN,Infinity])assert.match(validate({...defaults,flare}).join(' '),/0–45°.*overhang/);
 assert.deepEqual(validate({...defaults,flare:45}),[]);assert.deepEqual(validate({...defaults,flare:undefined}),[],'Older settings without flare stay valid');
 const small={...defaults,width:60,length:60,height:40,flare:40},one=makeTiles(small)[0];assert.ok(one);
 assert.match(layoutIssue({...one,layout:{columns:1,rows:1}},small)!,/too little floor/);
 const thin={...defaults,width:44,length:100,height:45,flare:13},t44=makeTiles(thin,{'0-0':{columns:1,rows:2}})[0];assert.equal(layoutIssue(t44,thin),undefined,'A base under 20 mm is fine while every compartment keeps its floor (printer, not a fixed cap)');assert.equal(layoutIssue({...one,layout:{columns:1,rows:1}},{...small,flare:10}),undefined);
 const tile=makeTiles(defaults)[0],s={...defaults,flare:30};
 assert.match(layoutIssue({...tile,layout:{columns:2,rows:1,xs:[0.15]}},s)!,/flared wall leaves too little floor/);assert.equal(layoutIssue({...tile,layout:{columns:2,rows:1,xs:[0.15]}},defaults),undefined);
 assert.equal(layoutIssue({...tile,layout:{columns:2,rows:1,xs:[0.85]}},s),undefined,'Interior side of the corner module does not lean');
 assert.throws(()=>tileGeometry({...tile,layout:{columns:2,rows:1,xs:[0.1]}},s),/fold/,'The mesher refuses a fold the checks would reject');
 const c={...defaultConnection,type:'dovetail' as const,width:10,count:4},big={...defaults,flare:45},tiles=makeTiles(big,{},c);
 assert.match(connectionErrors(big,c,tiles).join(' '),/run into a joint/);assert.deepEqual(connectionErrors({...big,flare:10},c,tiles),[]);
});
test('flared trays export and draw: STL, plate SVG slopes and project round-trip',()=>{
 const s={...defaults,flare:30},tile={...makeTiles(s)[0],layout:{columns:3,rows:2,xs:[0.3,0.8],ys:[0.4]}};assert.ok(layoutFits(tile,s));
 const bytes=binarySTL(tile,s),count=new DataView(bytes.buffer).getUint32(80,true);assert.equal(bytes.length,84+50*count);
 const saved=JSON.parse(JSON.stringify(serializeProject({settings:s,layouts:{'0-0':tile.layout,'0-1':{columns:2,rows:1,split:40,xs:[0.9,0.95]}},connection:defaultConnection,printer:defaultPrinter})));
 assert.equal(saved.version,PROJECT_VERSION);assert.deepEqual(saved.layouts['0-1'],{columns:2,rows:1,split:40},'Mismatched positions are dropped on save');
 const back=parseProject(saved);assert.equal(back.settings.flare,30);assert.deepEqual(back.layouts['0-0'],tile.layout);
 for(const bad of [{xs:[0.5]},{xs:[0.6,0.3]},{xs:[0,0.5]},{xs:[0.5,1]},{xs:[0.2,NaN]},{ys:[0.2,0.3]},{xs:'0.3,0.6'}])assert.throws(()=>parseProject({...saved,layouts:{'0-0':{columns:3,rows:2,...bad}}}),`Rejects ${JSON.stringify(bad)}`);
 assert.throws(()=>parseProject({...saved,settings:{...s,flare:60}}));
 for(const n of [1e8,4e9]){const t0=Date.now();assert.throws(()=>parseProject({...saved,layouts:{'0-0':{columns:n,rows:1}}}),'Rejects an impossible compartment count');assert.ok(Date.now()-t0<200,'…before building divider arrays');}
 assert.ok(/narrow/.test(layoutIssue({...makeTiles(defaults)[0],layout:{columns:4e9,rows:1}},defaults)!),'layoutIssue rejects a huge count arithmetically');
 const walls=(st:typeof defaults)=>{const ts=makeTiles(st),svg=plateSVG(planPlates(ts,st,defaultConnection)[0],st,defaultConnection);assert.ok(!svg.includes('NaN'));return (svg.match(/data-surface="slope" d="([^"]*)"/)?.[1].match(/M/g)||[]).length;};
 assert.ok(walls(s)>0&&walls(defaults)===0,'The visible inside slope of a flared wall is drawn (as a light slope band) in the top view');
 const v2=parseProject({version:2,settings:defaults,layouts:{'0-0':{columns:2,rows:1,split:30}},connection:defaultConnection,printer:defaultPrinter});assert.deepEqual(dividerFractions(v2.layouts['0-0'],'x'),[0.3]);
});
test('withoutDivider removes a single divider cleanly while preserving remaining positions and watertight meshes',()=>{
 const l0={columns:4,rows:2,xs:[0.2,0.5,0.8],ys:[0.35]};
 const l1=withoutDivider(l0,'x',1);assert.equal(l1.columns,3);assert.deepEqual(l1.xs,[0.2,0.8]);assert.deepEqual(l1.ys,[0.35]);
 const l2=withoutDivider(l1,'x',0);assert.equal(l2.columns,2);assert.deepEqual(l2.xs,[0.8]);
 const l3=withoutDivider(l2,'x',0);assert.equal(l3.columns,1);assert.equal(l3.xs,undefined);assert.equal(l3.split,undefined);
 const lEven=withoutDivider({columns:3,rows:1,xs:[0.25,0.5]},'x',0);assert.equal(lEven.columns,2);assert.equal(lEven.xs,undefined,'Remaining 0.5 normalizes to even spacing');
 const lLegacy=withoutDivider({columns:2,rows:1,split:35},'x',0);assert.equal(lLegacy.columns,1);assert.equal(lLegacy.split,undefined);
 assert.deepEqual(withoutDivider(l0,'x',9),l0,'Out-of-bounds index is a no-op');
 const tile=makeTiles(defaults)[0];
 for(const layout of [l1,l2,l3,lEven,withoutDivider(l0,'y',0)]){const g=tileGeometry({...tile,layout},defaults);inspect(g);g.dispose();}
});
