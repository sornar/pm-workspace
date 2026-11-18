import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore} from '../server/kpi-store.ts';

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};}
function has(root:unknown,target:unknown):boolean{
 const todo:unknown[]=[root],seen=new Set<unknown>();while(todo.length){const value=todo.shift();if(Object.is(value,target))return true;if(!value||typeof value!=='object'||seen.has(value))continue;seen.add(value);
  const keys=Array.isArray(value)?Object.keys(value):value instanceof Error?['transactionErrors','cause']:[];
  for(const key of keys){const d=Object.getOwnPropertyDescriptor(value,key);if(d&&'value'in d)todo.push(d.value);}}
 return false;
}
const outcome=<T>(p:Promise<T>)=>p.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));

test('a socket error before the next operation blocks receipt SQL and remains uncertain',async()=>{
 const socket=Error('synthetic socket');
 class Client extends EventEmitter {
  statements:string[]=[];releaseArg:unknown;
  async query(sql:string){this.statements.push(sql);if(sql.startsWith('select team_id,team_name,sort_order'))this.emit('error',socket);return {command:sql.split(/\s+/)[0].toUpperCase(),rows:[]};}
  release(error?:unknown){this.releaseArg=error;}
 }
 class FakePool extends EventEmitter {client=new Client();async connect(){return this.client;}async end(){}}
 const pool=new FakePool(),store=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','synthetic',pool as unknown as Pool);
 const result=await outcome(store.transaction(async tx=>{await tx.teams().catch(()=>{});await tx.writeReceipt('not-written',{ok:true}).catch(()=>{});}));
 assert.equal(result.ok,false);if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(result.error,socket));}
 assert.equal(pool.client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
 assert.equal(pool.client.statements.includes('commit'),false);assert.ok(pool.client.statements.includes('rollback'));assert.ok(pool.client.releaseArg);
});

test('a socket error during COMMIT preserves the command tag and reports uncertainty',async()=>{
 const socket=Error('synthetic socket during commit');
 class Client extends EventEmitter {
  statements:string[]=[];releaseArg:unknown;
  async query(sql:string){this.statements.push(sql);if(sql==='commit')this.emit('error',socket);return {command:sql.split(/\s+/)[0].toUpperCase(),rows:[]};}
  release(error?:unknown){this.releaseArg=error;}
 }
 class FakePool extends EventEmitter {client=new Client();async connect(){return this.client;}async end(){}}
 const pool=new FakePool(),store=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','synthetic',pool as unknown as Pool);
 const result=await outcome(store.transaction(async()=>1));
 assert.equal(result.ok,false);if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.equal((result.error as {commitCommandTag?:unknown}).commitCommandTag,'COMMIT');assert.ok(has(result.error,socket));}
 assert.ok(pool.client.statements.includes('commit'));assert.ok(pool.client.releaseArg);
});

test('drained unawaited work retains its own later result failure',async()=>{
 const entered=deferred<void>(),gate=deferred<{rows:unknown}>(),resultError=Error('synthetic result getter');
 class Client extends EventEmitter {
  statements:string[]=[];releaseArg:unknown;
  async query(sql:string){this.statements.push(sql);if(sql.startsWith('select *, start_date::text')){entered.resolve();return gate.promise;}return {command:sql.split(/\s+/)[0].toUpperCase(),rows:[]};}
  release(error?:unknown){this.releaseArg=error;}
 }
 class FakePool extends EventEmitter {client=new Client();async connect(){return this.client;}async end(){}}
 const pool=new FakePool(),store=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','synthetic',pool as unknown as Pool);
 const result=outcome(store.transaction(async tx=>{void tx.get([1]);return 1;}));
 await entered.promise;await new Promise<void>(resolve=>setImmediate(resolve));gate.resolve({get rows(){throw resultError;}});
 const settled=await result;assert.equal(settled.ok,false);
 if(!settled.ok){assert.equal((settled.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(settled.error,resultError),'the drained operation failure must remain reachable');}
 assert.equal(pool.client.statements.includes('commit'),false);assert.ok(pool.client.statements.includes('rollback'));assert.ok(pool.client.releaseArg);
});

test('an unawaited result failure settled before root closure blocks a later receipt',async()=>{
 const resultError=Error('synthetic result getter');
 class Client extends EventEmitter {
  statements:string[]=[];releaseArg:unknown;
  async query(sql:string){this.statements.push(sql);if(sql.startsWith('select *, start_date::text'))return {get rows(){throw resultError;}};return {command:sql.split(/\s+/)[0].toUpperCase(),rows:[]};}
  release(error?:unknown){this.releaseArg=error;}
 }
 class FakePool extends EventEmitter {client=new Client();async connect(){return this.client;}async end(){}}
 const pool=new FakePool(),store=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','synthetic',pool as unknown as Pool);
 const result=await outcome(store.transaction(async tx=>{void tx.get([1]);await new Promise<void>(resolve=>setImmediate(resolve));await tx.writeReceipt('not-written',{ok:true}).catch(()=>{});}));
 assert.equal(result.ok,false);if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(result.error,resultError));}
 assert.equal(pool.client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
 assert.equal(pool.client.statements.includes('commit'),false);assert.ok(pool.client.statements.includes('rollback'));assert.ok(pool.client.releaseArg);
});

test('a caught audit serialization error blocks a later receipt',async()=>{
 const serializationError=Error('synthetic serialization');
 class Client extends EventEmitter {
  statements:string[]=[];releaseArg:unknown;
  async query(sql:string){this.statements.push(sql);return {command:sql.split(/\s+/)[0].toUpperCase(),rows:[]};}
  release(error?:unknown){this.releaseArg=error;}
 }
 class FakePool extends EventEmitter {client=new Client();async connect(){return this.client;}async end(){}}
 const pool=new FakePool(),store=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','synthetic',pool as unknown as Pool);
 const result=await outcome(store.transaction(async tx=>{await tx.audit({id:'synthetic',toJSON(){throw serializationError;}}).catch(()=>{});await tx.writeReceipt('not-written',{ok:true}).catch(()=>{});}));
 assert.equal(result.ok,false);if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(result.error,serializationError));}
 assert.equal(pool.client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_audit')||sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
 assert.equal(pool.client.statements.includes('commit'),false);assert.ok(pool.client.statements.includes('rollback'));assert.ok(pool.client.releaseArg);
});
