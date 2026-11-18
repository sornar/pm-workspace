import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore,type KpiRow} from '../server/kpi-store.ts';

// Synthetic fake client only: no socket, database, credentials or Production data.
const url='postgresql://unused:unused@fixture.supabase.co/postgres';
const row={id:1,name:'Synthetic',owner:'Owner',team:'Team',team_id:'T',workstream_id:null,target:1,actual:0} as KpiRow;
const settled=<T>(promise:Promise<T>)=>promise.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
function contains(root:unknown,target:unknown):boolean{
 const seen=new Set<unknown>();
 function visit(value:unknown):boolean{
  if(value===target)return true;
  if(value===null||(typeof value!=='object'&&typeof value!=='function')||seen.has(value))return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key=>{const d=Object.getOwnPropertyDescriptor(value,key);return !!d&&'value' in d&&visit(d.value);});
 }
 return visit(root);
}
type State={audits:string[];receipts:string[]};
class Client extends EventEmitter{
 statements:string[]=[];released:unknown[]=[];staged:State={audits:[],receipts:[]};committed:State={audits:[],receipts:[]};snapshots=new Map<string,State>();
 failAudit=false;constraint=false;failure:unknown=new Error('synthetic audit failure');
 async query(sql:string,params:unknown[]=[]):Promise<{command:string;rows:unknown[]}>{
  this.statements.push(sql);
  if(this.failAudit&&sql.startsWith('insert into pm_workspace.kpi_audit')){this.failAudit=false;throw this.failure;}
  if(this.constraint&&sql.startsWith('insert into public.kpis'))throw this.failure;
  if(sql==='begin')this.staged=structuredClone(this.committed);
  if(sql.startsWith('savepoint '))this.snapshots.set(sql.slice(10),structuredClone(this.staged));
  if(sql.startsWith('rollback to savepoint ')){const prior=this.snapshots.get(sql.slice(22));if(prior)this.staged=structuredClone(prior);}
  if(sql.startsWith('release savepoint '))this.snapshots.delete(sql.slice(18));
  if(sql.startsWith('insert into pm_workspace.kpi_audit'))this.staged.audits.push(String(params[0]));
  if(sql.startsWith('insert into pm_workspace.kpi_receipts'))this.staged.receipts.push(String(params[0]));
  if(sql==='commit')this.committed=structuredClone(this.staged);
  if(sql==='rollback')this.staged=structuredClone(this.committed);
  const rows=sql.startsWith('select team_id,team_name,is_active')?[{team_id:'T',team_name:'Team',is_active:true}]:[];
  return {command:sql.startsWith('rollback')?'ROLLBACK':sql.split(/\s+/)[0].toUpperCase(),rows};
 }
 release(error?:unknown){this.released.push(error);}
}
function fixture(){const client=new Client(),pool={on(){return this;},async connect(){return client;}} as unknown as Pool;return {client,store:new PostgresKpiStore(url,'synthetic',pool)};}
function assertNoCommit(client:Client){assert.equal(client.statements.includes('commit'),false);assert.ok(client.statements.includes('rollback'));assert.ok(client.released[0]);assert.deepEqual(client.committed,{audits:[],receipts:[]});}

for(const scope of ['root','child'] as const){
 test(`a settled ignored SQL failure in ${scope} cannot commit`,async()=>{
  const {client,store}=fixture();client.failAudit=true;
  const result=await settled(store.transaction(async tx=>{
   const body=async()=>{await tx.audit({id:'synthetic'}).catch(()=>{});return 1;};
   if(scope==='child')await tx.withSavepoint(body);else await body();
   await tx.writeReceipt('must-not-commit',{ok:true}).catch(()=>{});
   return 1;
  }));
  assert.equal(result.ok,false);if(!result.ok)assert.ok(contains(result.error,client.failure));
  assertNoCommit(client);
  assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
 });
}

test('ordinary business rejection still rolls back the child and permits a receipt',async()=>{
 const {client,store}=fixture(),business=new Error('synthetic business rejection');
 await store.transaction(async tx=>{
  const result=await tx.withSavepoint(async()=>{await tx.audit({id:'rolled-back'});throw business;});
  assert.equal(result.ok,false);if(!result.ok)assert.equal(result.error,business);
  await tx.writeReceipt('rejected',{code:'VALIDATION'});
 });
 assert.deepEqual(client.committed,{audits:[],receipts:['rejected']});
});

test('a later business error cannot mask an ignored SQL failure inside the child',async()=>{
 const {client,store}=fixture(),business=new Error('synthetic business rejection');client.failAudit=true;
 const result=await settled(store.transaction(async tx=>{
  const attempt=await tx.withSavepoint(async()=>{await tx.audit({id:'synthetic'}).catch(()=>{});throw business;});
  if(!attempt.ok)await tx.writeReceipt('must-not-commit',{code:'VALIDATION'}).catch(()=>{});
  return 1;
 }));
 assert.equal(result.ok,false);
 if(!result.ok){assert.ok(contains(result.error,client.failure));assert.ok(contains(result.error,business));}
 assertNoCommit(client);
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
});

test('a constraint-shaped non-put failure is uncertain even when caught in a child',async()=>{
 const {client,store}=fixture();client.failAudit=true;
 const failure=Object.assign(new Error('synthetic constraint-shaped audit failure'),{code:'23505'});
 client.failure=failure;
 const result=await settled(store.transaction(async tx=>{
  await tx.withSavepoint(async()=>{await tx.audit({id:'synthetic'}).catch(()=>{});return 1;}).catch(()=>{});
  await tx.writeReceipt('must-not-commit',{ok:true}).catch(()=>{});
  return 1;
 }));
 assert.equal(result.ok,false);
 if(!result.ok){assert.equal((result.error as {outcome?:unknown})?.outcome,'uncertain');assert.ok(contains(result.error,failure));}
 assertNoCommit(client);
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
});

for (const value of [undefined,null,17,Symbol('synthetic failure')]) {
 test(`an ignored non-Error SQL failure (${String(value)}) remains uncertain`,async()=>{
  const {client,store}=fixture();client.failAudit=true;client.failure=value;
  const result=await settled(store.transaction(async tx=>{
   await tx.audit({id:'synthetic'}).catch(()=>{});
   await tx.writeReceipt('must-not-commit',{ok:true}).catch(()=>{});
   return 1;
  }));
  assert.equal(result.ok,false);
  if(!result.ok)assert.equal((result.error as {outcome?:unknown})?.outcome,'uncertain');
  assertNoCommit(client);
  assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
 });
}

test('an error message getter cannot bypass poisoning or be invoked',async()=>{
 const {client,store}=fixture();client.failAudit=true;let reads=0;
 const failure=new Error('synthetic');Object.defineProperty(failure,'message',{get(){reads++;throw Error('untrusted getter');}});client.failure=failure;
 const result=await settled(store.transaction(async tx=>{
  await tx.audit({id:'synthetic'}).catch(()=>{});
  await tx.writeReceipt('must-not-commit',{ok:true}).catch(()=>{});
  return 1;
 }));
 assert.equal(result.ok,false);assert.equal(reads,0);assertNoCommit(client);
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
});

test('a proxy SQL error cannot bypass poisoning or trigger its traps',async()=>{
 const {client,store}=fixture();client.failAudit=true;let traps=0;
 client.failure=new Proxy(new Error('synthetic'),{getPrototypeOf(){traps++;throw Error('untrusted trap');},get(){traps++;throw Error('untrusted trap');}});
 const result=await settled(store.transaction(async tx=>{
  await tx.audit({id:'synthetic'}).catch(()=>{});
  await tx.writeReceipt('must-not-commit',{ok:true}).catch(()=>{});
  return 1;
 }));
 assert.equal(result.ok,false);assert.equal(traps,0);assertNoCommit(client);
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
});

test('a locally validated inner classification may still be handled by its parent',async()=>{
 const {client,store}=fixture();
 await store.transaction(async tx=>{
  const result=await tx.withSavepoint(async()=>{
   await assert.rejects(tx.put([{...row,team:'Different team'}]),(error:unknown)=>(error as {code?:string}).code==='VALIDATION');
   return 1;
  });
  assert.equal(result.ok,true);await tx.writeReceipt('handled',{ok:true});
 });
 assert.deepEqual(client.committed,{audits:[],receipts:['handled']});
 assert.ok(client.statements.includes('rollback to savepoint kpi_put'));
 assert.ok(client.statements.includes('release savepoint kpi_put'));
});

test('an unverified constraint-shaped inner failure remains uncertain',async()=>{
 const {client,store}=fixture();client.constraint=true;
 client.failure=Object.assign(new Error('synthetic constraint'),{code:'23514',constraint:'kpi_active_team'});
 const result=await settled(store.transaction(async tx=>{
  await tx.withSavepoint(async()=>{await tx.put([row]).catch(()=>{});return 1;}).catch(()=>{});
  await tx.writeReceipt('must-not-commit',{ok:true}).catch(()=>{});
 }));
 assert.equal(result.ok,false);if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(contains(result.error,client.failure));}
 assert.ok(client.statements.some(sql=>sql.startsWith('insert into public.kpis')));
 assert.equal(client.statements.includes('rollback to savepoint kpi_put'),false);
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
 assertNoCommit(client);
});
