import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore,type KpiRow} from '../server/kpi-store.ts';

const row={id:1,name:'Synthetic',owner:'Owner',team:'Team',team_id:'T',workstream_id:'W',target:1,actual:0} as KpiRow;
function has(root:unknown,target:unknown):boolean{
 const queue:unknown[]=[root],seen=new Set<unknown>();while(queue.length){const value=queue.shift();if(value===target)return true;if(!value||typeof value!=='object'||seen.has(value))continue;seen.add(value);
  const keys=Array.isArray(value)?Object.keys(value):value instanceof Error?['transactionErrors','cause']:[];
  for(const key of keys){const d=Object.getOwnPropertyDescriptor(value,key);if(d&&'value'in d)queue.push(d.value);}}
 return false;
}
function cyclic(root:unknown):boolean{
 const active=new Set<object>(),done=new Set<object>();const visit=(value:unknown):boolean=>{if(!value||typeof value!=='object')return false;if(active.has(value))return true;if(done.has(value))return false;active.add(value);
  const keys=Array.isArray(value)?Object.keys(value):value instanceof Error?['transactionErrors','cause']:[];
  for(const key of keys){const d=Object.getOwnPropertyDescriptor(value,key);if(d&&'value'in d&&visit(d.value))return true;}active.delete(value);done.add(value);return false;};return visit(root);
}

// The fake client never opens a connection. A scoped intrinsic hook injects a
// notification failure into the real, otherwise unmodified transaction helper.
for(const scope of ['root','child'] as const)for(const target of ['KPI put serialization failed.','Savepoint rollback or release failed.'] as const)
 test(`${scope}: notification failure for ${target} remains uncertain`,async()=>{
  const original=new Error('synthetic serialization'),descriptor=Object.getOwnPropertyDescriptor(Object,'is');assert.ok(descriptor&&'value'in descriptor);
  const originalIs=descriptor.value as typeof Object.is;let signal:Error|undefined;
  const restore=()=>Object.defineProperty(Object,'is',descriptor);
  class Client extends EventEmitter {
   statements:string[]=[];releaseArg:unknown;
   async query(sql:string){this.statements.push(sql);
    if(sql.startsWith('select team_id,team_name,is_active'))return {command:'SELECT',rows:[{team_id:'T',team_name:'Team',is_active:true}]};
    if(sql.startsWith('select id,"teamId"'))return {command:'SELECT',rows:[{id:'W',team_id:'T',is_active:true}]};
    return {command:sql.split(/\s+/)[0].toUpperCase(),rows:[]};
   }
   release(error?:unknown){this.releaseArg=error;}
  }
  class FakePool extends EventEmitter {client=new Client();async connect(){return this.client;}async end(){}}
  const pool=new FakePool(),store=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','synthetic',pool as unknown as Pool);
  try{
   const result=await store.transaction(async tx=>{
    const input={...row,extra:{toJSON(){
     void tx.teams();
     Object.defineProperty(Object,'is',{...descriptor,value(a:unknown,b:unknown){
      if(a instanceof Error&&a.message===target){restore();signal=new Error('synthetic notification');Object.defineProperty(signal,'cause',{value:a});throw signal;}
      return originalIs(a,b);
     }});
     throw original;
    }}} as KpiRow;
    const body=async()=>{await tx.put([input]).catch(()=>{});};
    if(scope==='child')await tx.withSavepoint(body).catch(()=>{});else await body();
    await tx.writeReceipt('not-written',{ok:true}).catch(()=>{});
   }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
   restore();assert.ok(signal,'the scoped notification fault must fire');assert.equal(result.ok,false);
   if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(result.error,original));assert.ok(has(result.error,signal));assert.equal(cyclic(result.error),false);}
   assert.equal(pool.client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
   assert.equal(pool.client.statements.includes('commit'),false);assert.ok(pool.client.statements.includes('rollback'));assert.ok(pool.client.releaseArg);
  }finally{restore();await store.close();}
 });
