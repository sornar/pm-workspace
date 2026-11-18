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
 async query(sql:string,params:unknown[]=[]):Promise<{command:string;rows:unknown[]}>{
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


// Deliberate adversarial diagnostics. They run only against the synthetic client.
test('expired child scope cannot write while the root transaction remains open',async()=>{
 const {client,store}=fixture(),gate=deferred();
 let late:Promise<{ok:true;value:void}|{ok:false;error:unknown}>|undefined;
 await store.transaction(async tx=>{
  const child=await tx.withSavepoint(async()=>{
   late=settle((async()=>{await gate.promise;await tx.audit({id:'late-child'});})());
   return 1;
  });
  assert.equal(child.ok,true);gate.resolve();assert.ok(late);
  assert.equal((await bounded(late)).ok,false);
  await tx.writeReceipt('normal',{ok:true});
 });
 assert.deepEqual(client.committed,{receipts:['normal'],audits:[]});
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_audit')),false);
});

test('expired child scope cannot start a fresh savepoint while root remains open',async()=>{
 const {client,store}=fixture(),gate=deferred();
 let late:Promise<unknown>|undefined;
 await store.transaction(async tx=>{
  const child=await tx.withSavepoint(async()=>{
   late=settle((async()=>{await gate.promise;return tx.withSavepoint(async()=>1);})());
   return 1;
  });
  assert.equal(child.ok,true);gate.resolve();assert.ok(late);
  assert.equal((await bounded(late) as {ok:boolean}).ok,false);
  await tx.writeReceipt('normal',{ok:true});
 });
 assert.equal(client.statements.filter(sql=>sql==='savepoint kpi_command_work').length,1);
 assert.deepEqual(client.committed,{receipts:['normal'],audits:[]});
});

test('a settled ignored infrastructure write failure cannot produce a commit',async()=>{
 const {client,store}=fixture();
 client.failSql='insert into pm_workspace.kpi_audit(id,body) values($1,$2)';
 const result=await bounded(settle(store.transaction(async tx=>{
  void tx.audit({id:'ignored'}).catch(()=>{});
  await new Promise<void>(resolve=>setImmediate(resolve));
  return 1;
 })));
 assert.equal(result.ok,false);if(!result.ok)assert.ok(contains(result.error,client.failure));
 noCommit(client);
});

test('overlap poison stops later receipt and audit SQL',async()=>{
 const {client,store}=fixture();client.holdTeam=true;let pending:Promise<unknown>|undefined;
 const result=settle(store.transaction(async tx=>{
  pending=settle(tx.put([row]));await client.entered.promise;
  assert.equal((await settle(tx.teams())).ok,false);
  assert.equal((await settle(tx.audit({id:'must-not-dispatch'}))).ok,false);
  assert.equal((await settle(tx.writeReceipt('must-not-dispatch',{ok:true}))).ok,false);
 }));
 try{assert.equal((await bounded(result)).ok,false);noCommit(client);}
 finally{client.gate.resolve();if(pending)await bounded(pending);}
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_audit')),false);
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
 assert.deepEqual(client.afterRelease,[]);
});
