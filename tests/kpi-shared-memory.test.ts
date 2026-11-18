import test from 'node:test';
import assert from 'node:assert/strict';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {KpiService} from '../server/kpi-protocol.ts';

const actor={id:'synthetic-owner',name:'Synthetic',role:'PM'};
const row={id:41001,name:'Original',owner:'Synthetic',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:0,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}};
const shared=()=>new Uint8Array(new SharedArrayBuffer(4));

test('a caller cannot alter a hashed command through shared memory',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store),view=shared();view[0]=1;
 const command={type:'save',rows:[{...row,smart:{view}}],expected:{41001:null}};
 await assert.rejects(service.execute(actor,{requestId:'shared-command-01',command},()=>{view[0]=9;}),/shared memory/i);
 assert.deepEqual(await store.list(10,0),[]);
 assert.equal((await service.outcome(actor,'shared-command-01')).status,'unfinished');
});

test('a document cannot retain a shared buffer after commit',async()=>{
 const store=new DemoKpiStore(),view=shared();view[0]=1;
 await assert.rejects(store.transaction(tx=>tx.writeDocument('fixture','shared',{view})),/shared memory/i);
 view[0]=9;
 assert.equal(await store.transaction(tx=>tx.document('fixture','shared')),null);
});

test('shared memory hidden in a Map, Set, DataView or cycle is rejected',async()=>{
 for(const build of [
  ()=>new Map([['x',shared()]]),
  ()=>new Map([[shared(),1]]),
  ()=>new Set([shared().buffer]),
  ()=>new DataView(shared().buffer),
  ()=>new Error('synthetic',{cause:shared()}),
  ()=>{const value:Record<string,unknown>={view:shared()};value.self=value;return value;}
 ]){
  const store=new DemoKpiStore();
  await assert.rejects(store.transaction(tx=>tx.writeDocument('fixture','shared',{value:build()})),/shared memory/i);
  assert.equal(await store.transaction(tx=>tx.document('fixture','shared')),null);
 }
});

test('a shared transaction result rolls back staged data and allows a later safe transaction',async()=>{
 const store=new DemoKpiStore(),view=shared();
 await assert.rejects(store.transaction(async tx=>{await tx.writeDocument('fixture','value',{value:1});return {view};}),/shared memory/i);
 assert.equal(await store.transaction(tx=>tx.document('fixture','value')),null);
 await store.transaction(tx=>tx.writeDocument('fixture','value',{value:2}));
 assert.deepEqual(await store.transaction(tx=>tx.document('fixture','value')),{value:2});
});

test('ordinary non-shared binary data remains isolated and usable in memory',async()=>{
 const store=new DemoKpiStore(),view=new Uint8Array([1,2]);
 await store.transaction(tx=>tx.writeDocument('fixture','binary',{view}));view[0]=9;
 const saved=await store.transaction(tx=>tx.document('fixture','binary'));
 assert.deepEqual(Array.from(saved?.view??[]),[1,2]);
});
