import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore} from '../server/kpi-store.ts';

const url='postgresql://unused:unused@fixture.supabase.co/postgres';
const settle=(p:Promise<unknown>)=>p.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));

function contains(root:unknown,target:unknown):boolean {
 const seen=new Set<unknown>();
 function visit(value:unknown):boolean {
  if(value===target)return true;
  if(value===null||(typeof value!=='object'&&typeof value!=='function')||seen.has(value))return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key=>{
   const d=Object.getOwnPropertyDescriptor(value,key);
   return !!d&&'value' in d&&visit(d.value);
  });
 }
 return visit(root);
}

type State={receipts:string[];audits:string[]};
class FakePool {
 idle:FakeClient|undefined;
 acquisitions:FakeClient[]=[];
 committed:State={receipts:[],audits:[]};
 failSql:string|undefined;
 failure=new Error('synthetic savepoint failure');
 constraint:Error|undefined;
 rollbackFailure:Error|undefined;
 commitFailure:Error|undefined;
 releaseFailure:Error|undefined;
 rollbackTag='ROLLBACK';
 commitTag='COMMIT';
 on() {return this;}
 async connect() {
  const client=this.idle??new FakeClient(this);
  this.idle=undefined;
  this.acquisitions.push(client);
  return client;
 }
}
class FakeClient extends EventEmitter {
 pool:FakePool;
 statements:string[]=[];
 parameters:unknown[][]=[];
 releaseArgs:unknown[]=[];
 staged:State={receipts:[],audits:[]};
 snapshots=new Map<string,State>();
 constructor(pool:FakePool){super();this.pool=pool;}
 async query(sql:string,params:unknown[]=[]):Promise<{command:string;rows:Record<string,unknown>[]}> {
  this.statements.push(sql);this.parameters.push(params);
  if(sql===this.pool.failSql){this.pool.failSql=undefined;throw this.pool.failure;}
  if(sql==='rollback'&&this.pool.rollbackFailure)throw this.pool.rollbackFailure;
  if(sql==='commit'&&this.pool.commitFailure)throw this.pool.commitFailure;
  if(sql==='begin')this.staged=structuredClone(this.pool.committed);
  if(sql.startsWith('savepoint '))this.snapshots.set(sql.slice('savepoint '.length),structuredClone(this.staged));
  if(sql.startsWith('rollback to savepoint ')){
   const saved=this.snapshots.get(sql.slice('rollback to savepoint '.length));
   if(saved)this.staged=structuredClone(saved);
  }
  if(sql.startsWith('release savepoint '))this.snapshots.delete(sql.slice('release savepoint '.length));
  if(sql.startsWith('insert into public.kpis')&&this.pool.constraint)throw this.pool.constraint;
  if(sql.startsWith('insert into pm_workspace.kpi_receipts'))this.staged.receipts.push(String(params[0]));
  if(sql.startsWith('insert into pm_workspace.kpi_audit'))this.staged.audits.push(String(params[0]));
  if(sql==='commit'&&this.pool.commitTag==='COMMIT')this.pool.committed=structuredClone(this.staged);
  if(sql==='rollback')this.staged=structuredClone(this.pool.committed);
  const rows=sql.startsWith('select team_id,team_name,is_active')?[{team_id:'T',team_name:'Team',is_active:true}]:[];
  const command=sql==='commit'?this.pool.commitTag:sql==='rollback'?this.pool.rollbackTag:sql.startsWith('rollback')?'ROLLBACK':sql.split(/\s+/)[0].toUpperCase();
  return {command,rows};
 }
 release(error?:unknown){this.releaseArgs.push(error);if(this.pool.releaseFailure)throw this.pool.releaseFailure;if(!error)this.pool.idle=this;}
}
function store(pool:FakePool){return new PostgresKpiStore(url,'synthetic',pool as unknown as Pool);}
async function usableAfterFailure(pool:FakePool,first:FakeClient){
 assert.ok(first.releaseArgs[0]);
 assert.equal(first.releaseArgs.length,1);
 assert.equal(await store(pool).transaction(async()=>17),17);
 assert.notEqual(pool.acquisitions.at(-1),first);
}

test('healthy transaction commits and reuses its client',async()=>{
 const pool=new FakePool(),s=store(pool);
 assert.equal(await s.transaction(async tx=>{await tx.writeReceipt('r',{ok:true});await tx.audit({id:'a'});return 42;}),42);
 const first=pool.acquisitions[0];
 assert.deepEqual(pool.committed,{receipts:['r'],audits:['a']});
 assert.deepEqual(first.statements.slice(0,3),['begin',"set local lock_timeout='5s'","select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))"]);
 assert.equal(first.statements.at(-1),'commit');
 assert.equal(first.releaseArgs[0],undefined);
 assert.equal(await s.transaction(async()=>17),17);
 assert.equal(pool.acquisitions[1],first);
});

test('ROLLBACK-tagged COMMIT rejects and discards the client',async()=>{
 const pool=new FakePool();pool.commitTag='ROLLBACK';
 const result=await settle(store(pool).transaction(async tx=>{await tx.writeReceipt('r',{ok:true});await tx.audit({id:'a'});return 42;}));
 assert.equal(result.ok,false);
 if(!result.ok)assert.equal((result.error as {outcome?:string}).outcome,'rejected');
 assert.deepEqual(pool.committed,{receipts:[],audits:[]});
 const first=pool.acquisitions[0];assert.ok(first.statements.includes('commit'));assert.ok(first.statements.includes('rollback'));
 pool.commitTag='COMMIT';await usableAfterFailure(pool,first);
});

test('checked-out socket error prevents success and reuse',async()=>{
 const pool=new FakePool(),socket=new Error('synthetic socket');
 let resume!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(r=>{resume=r;}),ready=new Promise<void>(r=>{entered=r;});
 const result=settle(store(pool).transaction(async()=>{entered();await gate;return 42;}));
 await ready;
 const first=pool.acquisitions[0];assert.ok(first.listenerCount('error')>0);first.emit('error',socket);resume();
 const failure=await result;assert.equal(failure.ok,false);
 if(!failure.ok)assert.ok(contains(failure.error,socket));
 assert.equal(first.statements.includes('commit'),false);
 await usableAfterFailure(pool,first);
});

test('work and outer rollback errors are both retained',async()=>{
 const pool=new FakePool(),work=new Error('work'),rollback=new Error('outer rollback');pool.rollbackFailure=rollback;
 const result=await settle(store(pool).transaction(async()=>{throw work;}));
 assert.equal(result.ok,false);
 if(!result.ok){assert.ok(contains(result.error,work));assert.ok(contains(result.error,rollback));}
 pool.rollbackFailure=undefined;await usableAfterFailure(pool,pool.acquisitions[0]);
});


test('a COMMIT error is uncertain and retains the cause',async()=>{
 const pool=new FakePool(),commit=new Error('synthetic commit error');pool.commitFailure=commit;
 const result=await settle(store(pool).transaction(async tx=>{await tx.writeReceipt('r',{ok:true});return 42;}));
 assert.equal(result.ok,false);
 if(!result.ok){assert.equal((result.error as {outcome?:string}).outcome,'uncertain');assert.ok(contains(result.error,commit));}
 const first=pool.acquisitions[0];assert.ok(first.statements.includes('commit'));assert.ok(first.releaseArgs[0]);
});

test('release failure after confirmed COMMIT reports committed, not success',async()=>{
 const pool=new FakePool(),release=new Error('synthetic release error');pool.releaseFailure=release;
 const result=await settle(store(pool).transaction(async tx=>{await tx.writeReceipt('r',{ok:true});return 42;}));
 assert.equal(result.ok,false);
 if(!result.ok){assert.equal((result.error as {outcome?:string}).outcome,'committed');assert.ok(contains(result.error,release));}
 assert.deepEqual(pool.committed.receipts,['r']);
 assert.ok(pool.acquisitions[0].listenerCount('error')>0);
});

test('unexpected outer ROLLBACK tag reports uncertainty',async()=>{
 const pool=new FakePool(),work=new Error('synthetic work');pool.rollbackTag='UNKNOWN';
 const result=await settle(store(pool).transaction(async()=>{throw work;}));
 assert.equal(result.ok,false);
 if(!result.ok){assert.equal((result.error as {outcome?:string}).outcome,'uncertain');assert.ok(contains(result.error,work));}
 assert.ok(pool.acquisitions[0].releaseArgs[0]);
});

test('verified rollback preserves ordinary work error and discards failed client',async()=>{
 const pool=new FakePool(),work=new Error('synthetic work');
 const result=await settle(store(pool).transaction(async()=>{throw work;}));
 assert.equal(result.ok,false);if(!result.ok)assert.equal(result.error,work);
 await usableAfterFailure(pool,pool.acquisitions[0]);
});
