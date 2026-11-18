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


// The injected client-timeout simulates pg's error, not server-side termination.
test('caught pg read timeout blocks further application queries and remains uncertain',async()=>{
 const {client,store}=fixture();client.timeoutAudit=true;
 let first:{ok:boolean;error?:unknown}|undefined,teams:{ok:boolean}|undefined,receipt:{ok:boolean}|undefined;
 const result=await bounded(settle(store.transaction(async tx=>{
  first=await settle(tx.audit({id:'timed-out'}));
  teams=await settle(tx.teams());
  receipt=await settle(tx.writeReceipt('must-not-dispatch',{ok:true}));
  return 1;
 })));
 assert.equal(first?.ok,false);assert.equal(teams?.ok,false);assert.equal(receipt?.ok,false);
 assert.equal(result.ok,false);if(!result.ok){assert.ok(contains(result.error,client.timeout));assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');}
 assert.equal(client.serverStillRunning,true);noCommit(client);
 assert.equal(client.statements.some(sql=>sql.startsWith('select team_id,team_name,sort_order')),false);
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
});

test('timeout within put prevents savepoint cleanup and subsequent receipt dispatch',async()=>{
 const {client,store}=fixture();client.failure=new Error('Query read timeout');
 client.failSql='select team_id,team_name,is_active from public.teams where is_active=true and team_id=any($1::text[])';
 let put:{ok:boolean}|undefined,receipt:{ok:boolean}|undefined;
 const result=await bounded(settle(store.transaction(async tx=>{
  put=await settle(tx.put([row]));
  receipt=await settle(tx.writeReceipt('must-not-dispatch',{ok:true}));
  return 1;
 })));
 assert.equal(put?.ok,false);assert.equal(receipt?.ok,false);assert.equal(result.ok,false);
 if(!result.ok){assert.ok(contains(result.error,client.failure));assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');}
 noCommit(client);
 assert.equal(client.statements.includes('rollback to savepoint kpi_put'),false);
 assert.equal(client.statements.includes('release savepoint kpi_put'),false);
 assert.equal(client.statements.some(sql=>sql.startsWith('insert into pm_workspace.kpi_receipts')),false);
});

test('caught savepoint setup failure blocks subsequent application SQL',async()=>{
 const {client,store}=fixture();client.failSql='savepoint kpi_command_work';
 let failed:{ok:boolean}|undefined,teams:{ok:boolean}|undefined;
 const result=await bounded(settle(store.transaction(async tx=>{
  failed=await settle(tx.withSavepoint(async()=>1));teams=await settle(tx.teams());return 1;
 })));
 assert.equal(failed?.ok,false);assert.equal(teams?.ok,false);assert.equal(result.ok,false);
 if(!result.ok)assert.ok(contains(result.error,client.failure));
 noCommit(client);
 assert.equal(client.statements.some(sql=>sql.startsWith('select team_id,team_name,sort_order')),false);
});

for(const sql of ['begin',"set local lock_timeout='5s'","select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))"]){
 test(`known timeout during transaction setup remains uncertain: ${sql}`,async()=>{
  const {client,store}=fixture();client.failSql=sql;client.failure=Error('Query read timeout');
  let called=false;
  const result=await bounded(settle(store.transaction(async()=>{called=true;return 1;})));
  assert.equal(called,false);assert.equal(result.ok,false);
  if(!result.ok){assert.ok(contains(result.error,client.failure));assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');}
  noCommit(client);
 });
}

test('matching Error subclasses also fail closed for the known timeout message',async()=>{
 class TimeoutLike extends Error {}
 const {client,store}=fixture();client.timeoutAudit=true;client.timeout=new TimeoutLike('Query read timeout');
 const result=await bounded(settle(store.transaction(async tx=>{
  await settle(tx.audit({id:'timed-out'}));return 1;
 })));
 assert.equal(result.ok,false);if(!result.ok)assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');
 noCommit(client);
});
