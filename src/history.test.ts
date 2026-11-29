import test from 'node:test';
import assert from 'node:assert/strict';
import { COALESCE_MS, HISTORY_LIMIT, changedPaths, emptyHistory, push, record, redo, undo } from './history';
test('undo history: record, undo, redo, and a new edit clears redo',()=>{
 let h=emptyHistory<number>();h=record(h,1,'a',0);h=record(h,2,'b',1000);
 const u=undo(h,3)!;assert.equal(u.value,2);const u2=undo(u.history,2)!;assert.equal(u2.value,1);assert.equal(undo(u2.history,1),undefined);
 const r=redo(u2.history,1)!;assert.equal(r.value,2);assert.equal(redo(record(r.history,2,'c',5000),9),undefined);
});
test('undo history coalesces scrubs of the same field, caps its length, and gestures are one step',()=>{
 let h=emptyHistory<number>();for(let i=0;i<20;i++)h=record(h,i,'settings.width',i*50);assert.equal(h.past.length,1);assert.equal(h.past[0],0);
 h=record(h,20,'settings.width',19*50+COALESCE_MS+1);assert.equal(h.past.length,2,'A pause starts a new step');
 h=record(h,21,'settings.height',19*50+COALESCE_MS+2);assert.equal(h.past.length,3,'Another field starts a new step');
 h=push(h,22);h=record(h,23,'settings.height',19*50+COALESCE_MS+3);assert.equal(h.past.length,5,'Edits never merge into a gesture step');
 assert.equal(undo(record(emptyHistory<number>(),1,'x',0),2)!.history.sig,undefined,'Undo ends coalescing');
 let held=record(emptyHistory<number>(),0,'settings.height',0,7);held=record(held,1,'settings.height',5000,7);assert.equal(held.past.length,1,'One pointer press is one step, even when slow');
 held=record(held,2,'settings.height',9000,8);assert.equal(held.past.length,2,'A new press is a new step');
 let big=emptyHistory<number>();for(let i=0;i<HISTORY_LIMIT+50;i++)big=push(big,i);assert.equal(big.past.length,HISTORY_LIMIT);assert.equal(big.past[0],50);
});
test('changedPaths names the edited fields two levels deep',()=>{
 const a={settings:{width:1,height:2},layouts:{'0-0':{columns:1}},color:'x'},b={...a,settings:{...a.settings,width:3},layouts:{...a.layouts,'0-1':{columns:2}}};
 assert.deepEqual(changedPaths(a,b),['layouts.0-1','settings.width']);assert.deepEqual(changedPaths(a,a),[]);assert.deepEqual(changedPaths(a,{...a,color:'y'}),['color']);
});
