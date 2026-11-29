import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, makeTiles, validate, layoutFits, dividerFractions, type Settings } from './geometry';
import { connectionErrors, defaultConnection, moduleFootprint, type Connection } from './connections';
import { PRINTERS, defaultPrinter, maxTileFor, type Printer } from './printers';
import { bodyLimits, moduleSizes, openings, planDivider, planSeam, seamAt, seamIssue, snapStep, snapTo, MIN_MODULE, type EditContext } from './drag';
const mk4s=PRINTERS.find(p=>p.id==='prusamk4s')!;
const ctx=(settings:Settings=defaults,connection:Connection=defaultConnection,printer:Printer=defaultPrinter,layouts={}):EditContext=>({settings,connection,printer,layouts});
/** The committed sizes pass every validator the app uses. */
function committed(c:EditContext,axis:'x'|'y',sizes:number[]){
 const s={...c.settings,[axis==='x'?'columnWidths':'rowLengths']:sizes};assert.deepEqual(validate(s,c.printer),[]);
 const tiles=makeTiles(s,c.layouts,c.connection,c.printer);assert.ok(tiles.length);assert.deepEqual(connectionErrors(s,c.connection,tiles,c.printer),[]);
 for(const t of tiles)assert.ok(layoutFits(t,s));return tiles;
}
test('seam drag: module sizes trade off, sum constant, snapped and within the bed',()=>{
 const c=ctx(),start=moduleSizes(makeTiles(defaults),'x');assert.equal(start.length,3);
 const sum=start.reduce((a,b)=>a+b,0),plan=planSeam(c,'x',0,start,snapTo(start[0]+12.3,0.5)-start[0]);
 assert.equal(plan.limit,undefined);assert.equal(plan.sizes[0]%0.5,0);assert.ok(Math.abs(plan.sizes.reduce((a,b)=>a+b,0)-sum)<1e-9);assert.equal(plan.sizes[2],start[2]);committed(c,'x',plan.sizes);
 assert.ok(Math.abs(seamAt(defaults,start,0)-(defaults.clearance+start[0]+defaults.gap/2))<1e-9);
 assert.equal(snapStep({}),0.5);assert.equal(snapStep({shiftKey:true}),5);assert.equal(snapStep({altKey:true,shiftKey:true}),0);
});
test('seam drag past the Ender 3 Pro bed: request kept for the ghost, commit clamped at 210 mm',()=>{
 const c=ctx(),start=moduleSizes(makeTiles(defaults),'x'),plan=planSeam(c,'x',0,start,100);
 assert.equal(maxTileFor(defaultPrinter),210);assert.ok(Math.abs(plan.requested[0]-(start[0]+100))<1e-9);
 assert.equal(plan.sizes[0],210);assert.equal(plan.limit?.kind,'bed');assert.equal(plan.limit?.side,0);assert.equal(plan.limit?.max,210);
 assert.equal(plan.errors[0],'EXCEEDS ENDER 3 PRO BED (MAX 210 mm)');assert.equal(plan.errors[1],undefined);assert.match(plan.limit!.message,/Ender 3 Pro bed is 220 × 220 mm/);
 assert.deepEqual(plan.marks.map(m=>[m.kind,+m.at.toFixed(6)]),[['bed',+(210-start[0]).toFixed(6)]]);committed(c,'x',plan.sizes);
 const narrow={...defaults,width:220},nc=ctx(narrow),left=planSeam(nc,'x',0,moduleSizes(makeTiles(narrow),'x'),-200);assert.equal(left.limit?.kind,'min');assert.equal(left.sizes[0],MIN_MODULE);assert.equal(left.errors[0],'BELOW MIN 20 mm');committed(nc,'x',left.sizes);
 // Exactly at the limit is valid and not flagged.
 assert.equal(planSeam(c,'x',0,start,210-start[0]).limit,undefined);
});
test('seam limits include the joint footprint on modules that carry a tab',()=>{
 const j={...defaultConnection,type:'dovetail' as const},c=ctx(defaults,j),tiles=makeTiles(defaults,{},j),start=moduleSizes(tiles,'x');
 assert.deepEqual(bodyLimits(defaults,j,defaultPrinter,'x',3).map(v=>+v.toFixed(6)),[205.4,205.4,210]);
 const grow0=planSeam(c,'x',0,start,150);assert.ok(Math.abs(grow0.sizes[0]-205.4)<1e-9);assert.match(grow0.errors[0]!,/MAX 205.4 mm/);assert.match(grow0.limit!.message,/joint tab/);
 const grow2=planSeam(c,'x',1,start,-150);assert.ok(Math.abs(grow2.sizes[2]-210)<1e-9,'The last column has no tab');assert.equal(grow2.limit?.side,1);
 for(const p of [grow0,grow2]){const t=committed(c,'x',p.sizes);for(const tile of t){const f=moduleFootprint(tile,{...defaults,columnWidths:p.sizes},j);assert.ok(f.width<=210+1e-7);}}
});
test('rectangular beds limit each axis separately, and a smaller max tile size is named as such',()=>{
 const s={...defaults,maxTile:maxTileFor(mk4s)},c=ctx(s,defaultConnection,mk4s),tiles=makeTiles(s,{},undefined,mk4s);
 const x=planSeam(c,'x',0,moduleSizes(tiles,'x'),500),y=planSeam(c,'y',0,moduleSizes(tiles,'y'),500);
 assert.equal(x.limit?.max,240);assert.equal(y.limit?.max,200);assert.equal(x.errors[0],'EXCEEDS PRUSA MK4S BED (MAX 240 mm)');assert.equal(y.errors[0],'EXCEEDS PRUSA MK4S BED (MAX 200 mm)');
 committed(c,'x',x.sizes);committed(c,'y',y.sizes);
 const small={...defaults,maxTile:150},t=planSeam(ctx(small),'x',0,moduleSizes(makeTiles(small),'x'),300);
 assert.equal(t.limit?.kind,'tile');assert.equal(t.errors[0],'EXCEEDS MAX TILE SIZE (MAX 150 mm)');
});
test('seam drag stops where compartments, flare or joints stop fitting',()=>{
 const layouts={'0-1':{columns:30,rows:1},'1-1':{columns:30,rows:1}},c=ctx(defaults,defaultConnection,defaultPrinter,layouts),start=moduleSizes(makeTiles(defaults,layouts),'x'),min=30*(2*defaults.wall+2);
 const plan=planSeam(c,'x',0,start,40);assert.equal(plan.limit?.kind,'fit');assert.equal(plan.errors[1],'COMPARTMENT TOO NARROW');assert.equal(plan.errors[0],undefined);
 assert.ok(plan.sizes[1]>min-1e-6&&plan.sizes[1]<min+0.02,`stops at the 30-compartment minimum, got ${plan.sizes[1]}`);
 assert.equal(seamIssue(c,'x',0,plan.sizes),undefined);committed(c,'x',plan.sizes);
 const flared={...defaults,flare:40},fc=ctx(flared),fs=moduleSizes(makeTiles(flared),'x'),fp=planSeam(fc,'x',0,fs,-140);
 assert.ok(fp.sizes[0]>MIN_MODULE+1,'A flared module needs more than the bare minimum');assert.equal(seamIssue(fc,'x',0,fp.sizes),undefined);committed(fc,'x',fp.sizes);
});
test('divider drag: free inside the physical range, clamped at the minimum opening or joint receiver',()=>{
 const tile={...makeTiles(defaults)[0],layout:{columns:3,rows:2}},c=ctx();
 const free=planDivider(c,tile,'x',0,0.2);assert.equal(free.limit,undefined);assert.equal(free.fraction,0.2);assert.deepEqual(dividerFractions(free.layout,'x'),[0.2,2/3]);
 const narrow=planDivider(c,tile,'x',0,0);assert.equal(narrow.limit?.kind,'fit');assert.equal(narrow.errors[0],'COMPARTMENT TOO NARROW');assert.ok(narrow.requested>0);
 assert.ok(layoutFits({...tile,layout:narrow.layout},defaults));assert.ok(Math.abs(openings({...tile,layout:narrow.layout},defaults,'x')[0]-(2+defaults.wall/2))<1e-6,'Stops at the minimum span');
 const past=planDivider(c,tile,'x',0,0.9);assert.ok(past.requested<2/3,'The request never crosses the next divider');assert.equal(past.errors[1],'COMPARTMENT TOO NARROW');
 const j={...defaultConnection,type:'dovetail' as const},jt=makeTiles(defaults,{},j).find(t=>t.edges?.left)!,jc=ctx(defaults,j);
 const recv=planDivider(jc,{...jt,layout:{columns:2,rows:1}},'x',0,0);assert.equal(recv.errors[0],'NO ROOM FOR JOINT');
 assert.deepEqual(connectionErrors(defaults,j,[{...jt,layout:recv.layout}]),[]);assert.ok(recv.fraction*jt.width>=j.depth+j.tolerance+2*defaults.wall+2-1e-6);
});
