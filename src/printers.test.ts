import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { defaults, makeTiles, validate } from './geometry';
import { defaultConnection, connectionErrors, moduleFootprint, MAX_MODULES, axisLimits } from './connections';
import { bedFor, packPlates, planPlates, plate3MF, plateSVG, printPack, printPackName, type Bed, type PrintPart } from './printing';
import { PRINTERS, bedLimits, defaultPrinter, customPrinter, maxTileFor, parsePrinter, printerErrors } from './printers';
import { LATEST_PROJECT_VERSION, PROJECT_VERSION, parseProject, serializeProject } from './project';
const xl=PRINTERS.find(p=>p.id==='prusaxl')!,mk4s=PRINTERS.find(p=>p.id==='prusamk4s')!;

test('printer presets have sensible build volumes and derived tile limits',()=>{
 assert.equal(defaultPrinter.id,'ender3pro');assert.equal(maxTileFor(defaultPrinter),210);assert.equal(defaults.maxTile,maxTileFor(defaultPrinter));
 assert.equal(maxTileFor(mk4s),240);assert.deepEqual(bedLimits(mk4s),{short:200,long:240});assert.equal(maxTileFor(xl),350);
 for(const p of PRINTERS){assert.deepEqual(printerErrors(p),[]);assert.equal(new Set(PRINTERS.map(x=>x.id)).size,PRINTERS.length);}
 assert.ok(printerErrors(customPrinter(49,200,200)).length);assert.ok(printerErrors(customPrinter(200,NaN,200)).length);assert.deepEqual(printerErrors(customPrinter(2000,1500,900)),[]);
 assert.equal(parsePrinter('prusaxl'),xl);assert.equal(parsePrinter({id:'nope'}),undefined);assert.equal(parsePrinter({id:'custom',width:40,length:300,height:300}),undefined);assert.deepEqual(parsePrinter({id:'custom',width:300,length:300,height:400}),customPrinter(300,300,400));
});
test('tray height is limited by the drawer and by the selected printer only',()=>{
 const s={...defaults,drawerHeight:400,height:300};
 const ender=validate(s);assert.equal(ender.length,1);assert.match(ender[0],/Ender 3 Pro's 250 mm build height/);assert.match(ender[0],/limited by your/);
 assert.equal(makeTiles(s).length,0);
 assert.deepEqual(validate(s,xl),[]);const tiles=makeTiles(s,{},undefined,xl);assert.ok(tiles.length);
 const plates=planPlates(tiles,s,defaultConnection,xl);assert.ok(plates.every(p=>p.parts.every(x=>x.height===300)));
 assert.throws(()=>planPlates(tiles,s,defaultConnection),/taller than the 250 mm/);
 const drawer=validate({...defaults,drawerHeight:100,height:120});assert.match(drawer[0],/At most 99 mm fits in your drawer/);
 assert.deepEqual(validate({...defaults,drawerHeight:6,height:5,base:0.6}),[]);assert.ok(validate({...defaults,drawerHeight:1000,height:999},customPrinter(400,400,1000)).length===0);
});
test('huge drawers are valid and every module respects the printer tile limit',()=>{
 const s={...defaults,width:5000,length:3000};assert.deepEqual(validate(s),[]);
 for(const printer of [defaultPrinter,xl,mk4s]){
  const p={...s,maxTile:maxTileFor(printer)},tiles=makeTiles(p,{},undefined,printer);assert.ok(tiles.length>0&&tiles.length<=MAX_MODULES);
  const {short,long}=bedLimits(printer);for(const t of tiles){assert.ok(Math.min(t.width,t.length)<=short+1e-7&&Math.max(t.width,t.length)<=long+1e-7);assert.ok(t.x+t.width<=p.width-p.clearance+1e-6);}
  const row=tiles.filter(t=>t.row===0);assert.ok(Math.abs(row.reduce((n,t)=>n+t.width,0)+(row.length-1)*p.gap-(p.width-2*p.clearance))<1e-6);
 }
 const c={...defaultConnection,type:'dovetail' as const},tiles=makeTiles(s,{},c);assert.deepEqual(connectionErrors(s,c,tiles),[]);
 for(const t of tiles){const f=moduleFootprint(t,s,c);assert.ok(f.width<=210+1e-7&&f.length<=210+1e-7);}
 const plates=planPlates(tiles,s,c);assert.equal(plates.flatMap(p=>p.parts).length,tiles.length);
 assert.ok(validate({...s,maxTile:211}).length,'Tile limit follows the bed');assert.deepEqual(validate({...s,maxTile:350},xl),[]);
 assert.match(validate({...defaults,maxTile:360},xl)[0],/20–350 mm/);
});
test('rectangular beds: the long side runs along one drawer axis, and every module still fits the bed',()=>{
 const s={...defaults,width:244,length:150,maxTile:maxTileFor(mk4s)};assert.deepEqual(validate(s,mk4s),[]);
 const one=makeTiles(s,{},undefined,mk4s);assert.equal(one.length,1);assert.deepEqual([one[0].width,one[0].length],[240,146]);assert.equal(planPlates(one,s,defaultConnection,mk4s).length,1);
 const turned=makeTiles({...s,width:150,length:244},{},undefined,mk4s);assert.deepEqual([turned[0].width,turned[0].length],[146,240]);
 assert.deepEqual(axisLimits({...defaults,maxTile:150},mk4s),{x:150,y:150},'Below the short side the limit is square');
 const strip=customPrinter(400,120,60),long={...defaults,width:800,length:110,height:40,maxTile:maxTileFor(strip)};assert.deepEqual(validate(long,strip),[]);assert.equal(makeTiles(long,{},undefined,strip).length,3);
 for(const c of [defaultConnection,{...defaultConnection,type:'dovetail' as const}]){
  const d={...defaults,maxTile:240},tiles=makeTiles(d,{},c,mk4s);assert.deepEqual(connectionErrors(d,c,tiles,mk4s),[]);assert.ok(tiles.length<9,'Fewer modules than a square 200 mm limit');
  for(const t of tiles){const f=moduleFootprint(t,d,c);assert.ok(Math.min(f.width,f.length)<=200+1e-7&&Math.max(f.width,f.length)<=240+1e-7);}
  assert.equal(planPlates(tiles,d,c,mk4s).flatMap(p=>p.parts).length,tiles.length);
 }
 const wide={...s,columnWidths:undefined,rowLengths:undefined},t=makeTiles(wide,{},undefined,mk4s);assert.match(connectionErrors(wide,defaultConnection,t.map(x=>({...x,length:230})),mk4s)[0],/print limit/);
});
test('packing honors non-default and rectangular beds',()=>{
 const check=(bed:Bed,parts:PrintPart[])=>{
  const plates=packPlates(parts,bed);assert.equal(plates.flatMap(p=>p.parts).length,parts.length);
  for(const plate of plates)for(let i=0;i<plate.parts.length;i++){const a=plate.parts[i];
   assert.ok(a.x>=bed.margin-1e-6&&a.y>=bed.margin-1e-6);assert.ok(a.x+a.placedWidth<=bed.width-bed.margin+1e-6&&a.y+a.placedLength<=bed.length-bed.margin+1e-6,`${a.id} inside ${bed.width}x${bed.length}`);
   for(const b of plate.parts.slice(i+1))assert.ok(a.x+a.placedWidth+bed.gap<=b.x+1e-6||b.x+b.placedWidth+bed.gap<=a.x+1e-6||a.y+a.placedLength+bed.gap<=b.y+1e-6||b.y+b.placedLength+bed.gap<=a.y+1e-6);
  }
  return plates;
 };
 const part=(i:number,width:number,length:number,height=40):PrintPart=>({id:`p${i}`,label:`P${i}`,kind:'module',width,length,height});
 const big=bedFor(xl),wide=bedFor(mk4s);assert.equal(big.margin,5);assert.equal(big.gap,6);
 assert.equal(check(big,Array.from({length:4},(_,i)=>part(i,165,165))).length,1,'Four 165 mm parts share a 360 mm bed');
 check(big,Array.from({length:12},(_,i)=>part(i,40+i*25,330-i*20)));
 const rotated=check(wide,[part(0,190,235)]);assert.equal(rotated[0].parts[0].rotated,true,'Long parts turn to the long bed axis');
 check(wide,Array.from({length:9},(_,i)=>part(i,60+i*15,200-i*10)));
 assert.throws(()=>packPlates([part(0,195,241)],wide),/does not fit the 250 × 210 mm bed/);
 assert.throws(()=>packPlates([part(0,100,100,221)],wide),/taller than the 220 mm build height/);
 assert.equal(packPlates([part(0,100,100,360)],big).length,1);
});
test('the module-count guard is cheap and explains the preview limit',()=>{
 const started=performance.now(),s={...defaults,width:100000,length:100000},errors=validate(s);
 assert.match(errors[0],/browser preview/);assert.match(errors[0],/2,000/);assert.equal(makeTiles(s).length,0);
 assert.match(validate({...defaults,width:1e12,length:1e12})[0],/browser preview/);
 const near={...defaults,width:9000,length:9000};assert.deepEqual(validate(near),[]);
 const c={...defaultConnection,type:'tongue' as const,depth:100},jointed={...defaults,width:9000,length:9000};assert.match(connectionErrors(jointed,c).join(' '),/browser preview/);
 assert.ok(performance.now()-started<100);
 assert.match(validate({...defaults,width:100,gap:60,maxTile:40})[0],/smaller than 20 mm/);
});
test('version 1 projects load with the default printer and version 2 keeps the printer',()=>{
 const v1=parseProject({version:1,settings:defaults,layouts:{'0-0':{columns:2,rows:3,split:40}},connection:{type:'dovetail',width:10,depth:4,tolerance:0.2,count:2},color:'#a8b7a0'});
 assert.equal(v1.printer,defaultPrinter);assert.equal(v1.version,PROJECT_VERSION);assert.equal(v1.connection.type,'dovetail');assert.equal(v1.color,'#a8b7a0');
 assert.equal(parseProject({version:1,settings:defaults,layouts:{},connection:{type:'bridge'}}).connection.type,'none');
 const tall={...defaults,drawerHeight:400,height:300};
 assert.throws(()=>parseProject({version:1,settings:tall,layouts:{}}),'Version 1 files are checked against the Ender 3 Pro');
 const saved=JSON.parse(JSON.stringify(serializeProject({settings:tall,layouts:{'0-0':{columns:12,rows:1,split:50}},connection:defaultConnection,color:'#e8e4d6',printer:xl})));
 assert.equal(saved.version,PROJECT_VERSION);const v2=parseProject({...saved,version:2});assert.equal(v2.printer.id,'prusaxl');assert.equal(v2.layouts['0-0'].columns,12);
 const custom=parseProject({...saved,printer:customPrinter(400,300,500)});assert.equal(custom.printer.width,400);
 for(const bad of [{...saved,version:LATEST_PROJECT_VERSION+1},{...saved,printer:{id:'unknown'}},{...saved,printer:customPrinter(30,300,300)},{...saved,layouts:{'0-0':{columns:0,rows:1,split:50}}},{...saved,layouts:{'0-0':{columns:2,rows:1,split:100}}},{...saved,layouts:{'0-0':{columns:1.5,rows:1,split:50}}},{...saved,settings:{...tall,height:400}},null,'text'])assert.throws(()=>parseProject(bad));
});
test('exports name the selected printer and its build volume',()=>{
 const s={...defaults,drawerHeight:400,height:300},tiles=makeTiles(s,{},defaultConnection,xl),plates=planPlates(tiles,s,defaultConnection,xl);
 const files=unzipSync(printPack(plates,tiles,s,defaultConnection,{},xl)),readme=strFromU8(files['START-HERE.txt']),manifest=JSON.parse(strFromU8(files['plate-manifest.json']));
 assert.match(readme,/for your Prusa XL\./);assert.match(readme,/360 x 360 x 360 mm/);assert.ok(!readme.includes('Ender'));
 assert.equal(manifest.printer,'Prusa XL');assert.deepEqual(manifest.bed,{width:360,length:360,height:360,margin:5,gap:6});
 const svg=plateSVG(plates[0],s,defaultConnection,true,xl);assert.match(svg,/viewBox="0 0 360 /);assert.match(svg,/· Prusa XL<\/text>/);
 const model=strFromU8(unzipSync(plate3MF(plates[0],s,defaultConnection,xl))['3D/3dmodel.model']);assert.match(model,/Prusa XL 360 x 360 x 360 mm/);
 assert.equal(printPackName(xl),'slotly-prusa-xl-print-plates.zip');assert.equal(printPackName(defaultPrinter),'slotly-ender-3-pro-print-plates.zip');assert.equal(printPackName(customPrinter()),'slotly-custom-printer-print-plates.zip');
});
