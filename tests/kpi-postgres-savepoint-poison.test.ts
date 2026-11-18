import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore,type KpiRow} from '../server/kpi-store.ts';

// Synthetic client only: these tests do not establish server-side cancellation
// or protect against detached, overlapping, or timed-out work.
const url='postgresql://unused:unused@fixture.supabase.co/postgres';
const row={id:1,name:'Synthetic',owner:'Owner',team:'Team',team_id:'T',workstream_id:null,target:1,actual:0} as KpiRow;
type State={receipts:string[];audits:string[]};

class Client extends EventEmitter {
 statements:string[]=[];releaseArgs:unknown[]=[];
 committed:State={receipts:[],audits:[]};staged:State={receipts:[],audits:[]};
 snapshots=new Map<string,State>();faults=new Map<string,unknown>();
 async query(sql:string,params:unknown[]=[]):Promise<{command:string;rows:KpiRow[]}>{
  this.statements.push(sql);
  const faultKey=this.faults.has(sql)?sql:sql.startsWith('insert into public.kpis')?'insert into public.kpis':sql;
  if(this.faults.has(faultKey)){const failure=this.faults.get(faultKey);this.faults.delete(faultKey);throw failure;}
  if(sql==='begin')this.staged=structuredClone(this.committed);
  if(sql.startsWith('savepoint '))this.snapshots.set(sql.slice('savepoint '.length),structuredClone(this.staged));
  if(sql.startsWith('rollback to savepoint ')){
   const snapshot=this.snapshots.get(sql.slice('rollback to savepoint '.length));
   if(snapshot)this.staged=structuredClone(snapshot);
  }
  if(sql.startsWith('release savepoint '))this.snapshots.delete(sql.slice('release savepoint '.length));
  if(sql.startsWith('insert into pm_workspace.kpi_receipts'))this.staged.receipts.push(String(params[0]));
  if(sql.startsWith('insert into pm_workspace.kpi_audit'))this.staged.audits.push(String(params[0]));
  if(sql==='commit')this.committed=structuredClone(this.staged);
  if(sql==='rollback')this.staged=structuredClone(this.committed);
  const rows=sql.startsWith('select team_id,team_name,is_active')
   ?[{team_id:'T',team_name:'Team',is_active:true} as unknown as KpiRow]
   :sql.startsWith('insert into public.kpis')?[row]:[];
  return {command:sql.startsWith('rollback')?'ROLLBACK':sql.split(/\s+/)[0].toUpperCase(),rows};
 }
 release(error?:unknown){this.releaseArgs.push(error);}
}
function fixture(){
 const client=new Client();
 const pool={on(){return this;},async connect(){return client;}} as unknown as Pool;
 return {client,store:new PostgresKpiStore(url,'synthetic',pool)};
}
function values(root:unknown):unknown[]{
 const seen=new Set<unknown>(),found:unknown[]=[];
 function visit(value:unknown){
  found.push(value);
  if(value===null||(typeof value!=='object'&&typeof value!=='function')||seen.has(value))return;
  seen.add(value);
  for(const name of Object.getOwnPropertyNames(value)){
   const descriptor=Object.getOwnPropertyDescriptor(value,name);
   if(descriptor&&'value' in descriptor)visit(descriptor.value);
  }
 }
 visit(root);return found;
}
function hasCycle(root:unknown):boolean {
 const visiting=new Set<unknown>(),visited=new Set<unknown>();
 function visit(value:unknown):boolean{
  if(value===null||(typeof value!=='object'&&typeof value!=='function'))return false;
  if(visiting.has(value))return true;
  if(visited.has(value))return false;
  visiting.add(value);
  for(const name of Object.getOwnPropertyNames(value)){
   const descriptor=Object.getOwnPropertyDescriptor(value,name);
   if(descriptor&&'value' in descriptor&&visit(descriptor.value))return true;
  }
  visiting.delete(value);visited.add(value);return false;
 }
 return visit(root);
}
function rolledBack(client:Client){
 assert.equal(client.statements.includes('commit'),false);
 assert.ok(client.statements.includes('rollback'));
 assert.ok(client.releaseArgs[0]);
 assert.deepEqual(client.committed,{receipts:[],audits:[]});
}

for(const name of ['kpi_command_work','kpi_put'] as const){
 for(const phase of ['setup','rollback','release','release-after-error'] as const){
  test(`caught ${name} ${phase} failure prevents commit and durable receipt`,async()=>{
   const {client,store}=fixture(),cleanup=Error('synthetic cleanup'),work=Error('synthetic business');
   const sql=phase==='setup'?`savepoint ${name}`:phase==='rollback'?`rollback to savepoint ${name}`:`release savepoint ${name}`;
   client.faults.set(sql,cleanup);
   const localRejection=name==='kpi_put'&&(phase==='rollback'||phase==='release-after-error');
   let caught:unknown;
   await assert.rejects(store.transaction(async tx=>{
    try{
     if(name==='kpi_command_work')await tx.withSavepoint(async()=>{
      await tx.audit({id:'partial'});
      if(phase==='rollback'||phase==='release-after-error')throw work;
      return 1;
     });
     else await tx.put([localRejection?{...row,team:'Different team'}:row]);
    }catch(error){caught=error;}
    await tx.writeReceipt('must-not-commit',{ok:true});
    return 1;
   }),error=>{
    assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
    assert.ok(values(error).includes(cleanup));
    if((phase==='rollback'||phase==='release-after-error')&&name==='kpi_command_work')assert.ok(values(error).includes(work));
    if(localRejection)assert.ok(values(error).some(value=>!!value&&typeof value==='object'&&(value as {code?:unknown}).code==='VALIDATION'));
    return true;
   });
   assert.ok(values(caught).includes(cleanup));rolledBack(client);
  });
 }
}

for(const phase of ['rollback','release-after-error'] as const)test(`a rejected SQL query blocks ${phase} savepoint cleanup`,async()=>{
 const {client,store}=fixture(),cleanup=Error('synthetic cleanup'),work=Error('synthetic query rejection');
 const sql=phase==='rollback'?'rollback to savepoint kpi_put':'release savepoint kpi_put';
 client.faults.set(sql,cleanup);client.faults.set('insert into public.kpis',work);
 await assert.rejects(store.transaction(async tx=>{await tx.put([row]).catch(()=>{});await tx.writeReceipt('must-not-commit',{ok:true}).catch(()=>{});}),error=>{
  assert.equal((error as {outcome?:unknown}).outcome,'uncertain');assert.ok(values(error).includes(work));assert.equal(values(error).includes(cleanup),false);return true;
 });
 assert.equal(client.statements.includes(sql),false);rolledBack(client);
});

test('inner cleanup failure blocks outer savepoint SQL without an introduced cycle',async()=>{
 const {client,store}=fixture(),inner=Error('private inner diagnostic'),outer=Error('private outer diagnostic');
 client.faults.set('release savepoint kpi_put',inner);
 client.faults.set('rollback to savepoint kpi_command_work',outer);
 await assert.rejects(store.transaction(tx=>tx.withSavepoint(()=>tx.put([row]))),error=>{
  assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
  assert.ok(values(error).includes(inner));assert.equal(values(error).includes(outer),false);
  assert.equal(hasCycle(error),false);
  assert.doesNotMatch(String(error),/private (inner|outer) diagnostic/);
  return true;
 });
 assert.equal(client.statements.includes('rollback to savepoint kpi_command_work'),false);
 rolledBack(client);
});

for(const thrown of [null,undefined]){
 test(`savepoint setup retains thrown ${String(thrown)} and cannot commit`,async()=>{
  const {client,store}=fixture();client.faults.set('savepoint kpi_put',thrown);
  await assert.rejects(store.transaction(async tx=>{
   let caught=false;try{await tx.put([row]);}catch{caught=true;}
   assert.equal(caught,true);
   await tx.writeReceipt('must-not-commit',{ok:true});
  }),error=>{
   const setup=values(error).find(value=>value instanceof Error&&value.message==='Savepoint setup failed.') as (Error & {transactionErrors?:unknown[]})|undefined;
   assert.ok(setup);assert.deepEqual(setup.transactionErrors,[thrown]);return true;
  });
  rolledBack(client);
 });
}

for(const fault of ['release','socket','both'] as const){
 test(`savepoint poison remains uncertain with ${fault} cleanup`,async()=>{
  const {client,store}=fixture(),setup=Error('synthetic setup failure'),socket=Error('synthetic socket'),release=Error('synthetic release');
  client.faults.set('savepoint kpi_command_work',setup);
  client.release=(error?:unknown)=>{
   client.releaseArgs.push(error);
   if(fault==='socket'||fault==='both')client.emit('error',socket);
   if(fault==='release'||fault==='both')throw release;
  };
  await assert.rejects(store.transaction(tx=>tx.withSavepoint(async()=>1)),error=>{
   assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
   assert.ok(values(error).includes(setup));
   if(fault==='socket'||fault==='both')assert.ok(values(error).includes(socket));
   if(fault==='release'||fault==='both')assert.ok(values(error).includes(release));
   return true;
  });
  assert.equal(client.statements.includes('commit'),false);assert.ok(client.statements.includes('rollback'));
 });
}
