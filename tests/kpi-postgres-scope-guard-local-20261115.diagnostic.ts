import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore, type KpiRow} from '../server/kpi-store.ts';

const url='postgresql://unused:unused@fixture.supabase.co/postgres';
const row={id:1,name:'Synthetic',owner:'Owner',team:'Team',team_id:'T',workstream_id:null,target:1,actual:0} as KpiRow;
const settle=<T>(p:Promise<T>)=>p.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
async function bounded<T>(p:Promise<T>):Promise<T>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([p,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('fixture deadline')),12000);})]);}finally{if(timer)clearTimeout(timer);}}
function contains(root:unknown,target:unknown):boolean {
 const seen=new Set<unknown>();
 function visit(value:unknown):boolean {
  if(value===target)return true;
  if(value===null||(typeof value!=='object'&&typeof value!=='function')||seen.has(value))return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key=>{const d=Object.getOwnPropertyDescriptor(value,key);return !!d&&'value' in d&&visit(d.value);});
 }
 return visit(root);
}

type State={receipts:string[];audits:string[]};
class Client extends EventEmitter {
 statements:string[]=[];afterRelease:string[]=[];releaseArgs:unknown[]=[];released=false;
 staged:State={receipts:[],audits:[]};committed:State={receipts:[],audits:[]};snapshots=new Map<string,State>();
 holdTeam=false;held=false;entered=deferred();gate=deferred();
 failSql:string|undefined;failure=new Error('synthetic cleanup failure');constraint:Error|undefined;
 timeoutAudit=false;timeout=new Error('Query read timeout');serverStillRunning=false;
 async query(sql:string,params:unknown[]=[]):Promise<{command:string;rows:any[]}>{
  this.statements.push(sql);if(this.released)this.afterRelease.push(sql);
  if(this.holdTeam&&!this.held&&sql.startsWith('select team_id,team_name,is_active')){this.held=true;this.entered.resolve();await this.gate.promise;}
  if(sql===this.failSql){this.failSql=undefined;throw this.failure;}
  if(this.timeoutAudit&&sql.startsWith('insert into pm_workspace.kpi_audit')){this.serverStillRunning=true;throw this.timeout;}
  if(this.constraint&&sql.startsWith('insert into public.kpis'))throw this.constraint;
  if(sql==='begin')this.staged=structuredClone(this.committed);
  if(sql.startsWith('savepoint '))this.snapshots.set(sql.slice('savepoint '.length),structuredClone(this.staged));
  if(sql.startsWith('rollback to savepoint ')){const snapshot=this.snapshots.get(sql.slice('rollback to savepoint '.length));if(snapshot)this.staged=structuredClone(snapshot);}
  if(sql.startsWith('release savepoint '))this.snapshots.delete(sql.slice('release savepoint '.length));
  if(sql.startsWith('insert into pm_workspace.kpi_receipts'))this.staged.receipts.push(String(params[0]));
  if(sql.startsWith('insert into pm_workspace.kpi_audit'))this.staged.audits.push(String(params[0]));
  if(sql==='commit')this.committed=structuredClone(this.staged);
  if(sql==='rollback')this.staged=structuredClone(this.committed);
  const rows=sql.startsWith('select team_id,team_name,is_active')?[{team_id:'T',team_name:'Team',is_active:true}]:sql.startsWith('insert into public.kpis')?[row]:[];
  return {command:sql.startsWith('rollback')?'ROLLBACK':sql.split(/\s+/)[0].toUpperCase(),rows};
 }
 release(error?:unknown){this.released=true;this.releaseArgs.push(error);}
}
function fixture(){const client=new Client();const pool={on(){return this;},async connect(){return client;}} as unknown as Pool;return {client,store:new PostgresKpiStore(url,'synthetic',pool)};}
function noCommit(client:Client){assert.equal(client.statements.includes('commit'),false);assert.ok(client.statements.includes('rollback'));assert.ok(client.releaseArgs[0]);assert.deepEqual(client.committed,{receipts:[],audits:[]});}

test('serial child operations and parent operations remain usable; nesting keeps its exact error',async()=>{
 const {client,store}=fixture();
 await store.transaction(async tx=>{
  const result=await tx.withSavepoint(async()=>{
   await assert.rejects(tx.withSavepoint(async()=>1),{message:'Nested KPI savepoints are not supported.'});
   return tx.put([row]);
  });
  assert.equal(result.ok,true);if(result.ok)assert.equal(result.value[0].id,1);
  await tx.writeReceipt('serial',{ok:true});
 });
 assert.equal(client.statements.filter(s=>s==='savepoint kpi_command_work').length,1);
 assert.equal(client.statements.at(-1),'commit');assert.deepEqual(client.committed.receipts,['serial']);
});

test('ordinary constraints map only after successful put cleanup',async()=>{
 const {client,store}=fixture();client.constraint=Object.assign(new Error('constraint'),{code:'23514',constraint:'kpi_active_team'});
 await store.transaction(async tx=>{
  await assert.rejects(tx.put([row]),(error:unknown)=>{assert.equal((error as {code?:string}).code,'VALIDATION');assert.match((error as Error).message,/Choose an active KPI team/);return true;});
  assert.deepEqual(client.statements.slice(-2),['rollback to savepoint kpi_put','release savepoint kpi_put']);
  await tx.writeReceipt('rejection',{code:'VALIDATION'});
 });
 assert.equal(client.statements.at(-1),'commit');assert.deepEqual(client.committed.receipts,['rejection']);
});

test('ordinary savepoint rejection rolls back partial work and permits a durable receipt',async()=>{
 const {client,store}=fixture(),work=new Error('business rejection');
 await store.transaction(async tx=>{
  const result=await tx.withSavepoint(async()=>{await tx.audit({id:'partial'});throw work;});
  assert.equal(result.ok,false);if(!result.ok)assert.equal(result.error,work);
  await tx.writeReceipt('rejection',{code:'VALIDATION'});
 });
 assert.deepEqual(client.committed,{receipts:['rejection'],audits:[]});
});

test('caught overlapping operations poison before a second operation can issue SQL',async()=>{
 const {client,store}=fixture();client.holdTeam=true;let pending:Promise<unknown>|undefined;
 const transaction=settle(store.transaction(async tx=>{
  pending=settle(tx.put([row]));await client.entered.promise;
  const second=await settle(tx.put([row]));assert.equal(second.ok,false);
  await settle(tx.writeReceipt('must-not-commit',{ok:true}));
 }));
 try{const result=await bounded(transaction);assert.equal(result.ok,false);noCommit(client);assert.equal(client.statements.filter(s=>s==='savepoint kpi_put').length,1);}
 finally{client.gate.resolve();if(pending)await bounded(pending);}
 assert.deepEqual(client.afterRelease,[]);
});

for(const scope of ['root','child'] as const)for(const mode of ['return','throw'] as const){
 test(`${scope} ${mode} with a held operation cannot commit or enqueue cleanup after closure`,async()=>{
  const {client,store}=fixture();client.holdTeam=true;const work=new Error('synthetic work');let pending:Promise<unknown>|undefined;
  const transaction=settle(store.transaction(async tx=>{
   const body=async()=>{pending=settle(tx.put([row]));await client.entered.promise;if(mode==='throw')throw work;return 1;};
   return scope==='child'?tx.withSavepoint(body):body();
  }));
  try{
   const result=await bounded(transaction);assert.equal(result.ok,false);if(!result.ok&&mode==='throw')assert.ok(contains(result.error,work));
   noCommit(client);
   if(scope==='child'){assert.equal(client.statements.includes('rollback to savepoint kpi_command_work'),false);assert.equal(client.statements.includes('release savepoint kpi_command_work'),false);}
  }finally{client.gate.resolve();if(pending)await bounded(pending);}
  assert.deepEqual(client.afterRelease,[]);
 });
}

test('escaped child and root contexts cannot issue SQL after release',async()=>{
 const {client,store}=fixture(),gate=deferred();let childLate:Promise<unknown>|undefined,rootLate:Promise<unknown>|undefined;
 await store.transaction(async tx=>{
  const result=await tx.withSavepoint(async()=>{childLate=settle((async()=>{await gate.promise;await tx.audit({id:'late-child'});})());return 1;});
  assert.equal(result.ok,true);
  rootLate=settle((async()=>{await gate.promise;await tx.audit({id:'late-root'});})());
  await tx.writeReceipt('normal',{ok:true});
 });
 gate.resolve();const results=await bounded(Promise.all([childLate!,rootLate!]));
 assert.ok(results.every(result=>!(result as {ok:boolean}).ok));assert.deepEqual(client.afterRelease,[]);
 assert.deepEqual(client.committed,{receipts:['normal'],audits:[]});
});

test('a caught pg read timeout poisons before receipt or commit',async()=>{
 const {client,store}=fixture();client.timeoutAudit=true;
 const result=await bounded(settle(store.transaction(async tx=>{
  await settle(tx.audit({id:'timed-out'}));await settle(tx.writeReceipt('must-not-commit',{ok:true}));return 1;
 })));
 assert.equal(result.ok,false);if(!result.ok)assert.ok(contains(result.error,client.timeout));
 assert.equal(client.serverStillRunning,true);noCommit(client);
 assert.equal(client.statements.some(s=>s.startsWith('insert into pm_workspace.kpi_receipts')),false);
});

for(const name of ['kpi_command_work','kpi_put'] as const)for(const phase of ['setup','rollback','release','release-after-error'] as const){
 test(`caught ${name} ${phase} failure poisons and retains diagnostics`,async()=>{
  const {client,store}=fixture(),work=new Error('synthetic work');
  client.failSql=phase==='setup'?`savepoint ${name}`:phase==='rollback'?`rollback to savepoint ${name}`:`release savepoint ${name}`;
  if(name==='kpi_put'&&(phase==='rollback'||phase==='release-after-error'))client.constraint=work;
  let caught:unknown,called=false;
  const result=await bounded(settle(store.transaction(async tx=>{
   try{
    if(name==='kpi_command_work')await tx.withSavepoint(async()=>{called=true;if(phase==='rollback'||phase==='release-after-error')throw work;return 1;});
    else{called=true;await tx.put([row]);}
   }catch(error){caught=error;}
   await settle(tx.writeReceipt('must-not-commit',{ok:true}));return 1;
  })));
  assert.equal(called,name==='kpi_put'||phase!=='setup');assert.ok(contains(caught,client.failure));
  assert.equal(result.ok,false);if(!result.ok){assert.ok(contains(result.error,client.failure));if(phase==='rollback'||phase==='release-after-error')assert.ok(contains(result.error,work));}
  noCommit(client);
 });
}

test('an abandoned tracked rejection has an observer',async()=>{
 const {client,store}=fixture();client.holdTeam=true;
 const result=settle(store.transaction(async tx=>{void tx.put([row]);await client.entered.promise;return 1;}));
 try{assert.equal((await bounded(result)).ok,false);noCommit(client);}
 finally{client.gate.resolve();}
 await new Promise<void>(resolve=>setImmediate(resolve));
 assert.deepEqual(client.afterRelease,[]);
});
