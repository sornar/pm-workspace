import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {emptyAccessState} from '../src/domain/access.ts';
import type {KpiCycleState} from '../src/domain/kpi-period-model.ts';
import {MemoryKpiPeriodStore} from '../server/kpi-period-store.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';

const scope='synthetic-workspace';
const cycle={id:'synthetic-cycle',scope,teamId:'team-a',periodSchemeId:'monthly',period:{month:'2026-10'}} as KpiCycleState;
const receipt={hash:'a'.repeat(64),action:'SAVE_KPI_MEASUREMENT' as const,cycleId:cycle.id,result:{id:cycle.id,version:1}};
const memory=()=>new MemoryKpiPeriodStore({scope,members:[],access:emptyAccessState(),activeTeamIds:[],kpis:[]});

test('Period memory transaction rolls back partial work before committing an outer receipt',async()=>{
 const store=memory();
 const attempt=await store.transaction(scope,async tx=>{
  const rejected=await tx.withSavepoint(async()=>{
   await tx.writeCycle(cycle);
   await tx.audit({scope,cycleId:cycle.id,requestId:'request-001',actorId:'actor',action:'SYNTHETIC',beforeVersion:null,afterVersion:1,at:'2026-11-14T00:00:00Z'});
   throw Error('business-rejection');
  });
  await tx.writeReceipt('actor','request-001',receipt);return rejected;
 });
 assert.equal(attempt.ok,false);assert.deepEqual(store.auditEvents(),[]);
 assert.equal(await store.transaction(scope,tx=>tx.readCycle(cycle.id)),null);
 assert.deepEqual(await store.transaction(scope,tx=>tx.readReceipt('actor','request-001')),receipt);
});

test('Period transaction lock remains held through rollback and outer receipt',async()=>{
 const store=memory(),events:string[]=[];let release!:()=>void,started!:()=>void;
 await store.transaction(scope,async tx=>assert.equal(typeof tx.withSavepoint,'function'));
 const waiting=new Promise<void>(resolve=>{release=resolve;}),entered=new Promise<void>(resolve=>{started=resolve;});
 const first=store.transaction(scope,async tx=>{
  const result=await tx.withSavepoint(async()=>{events.push('first-work');started();await waiting;throw Error('reject');});
  assert.equal(result.ok,false);await tx.writeReceipt('actor','request-001',receipt);events.push('receipt');
 });
 await entered;
 const second=store.transaction(scope,async tx=>{events.push('second');assert.ok(await tx.readReceipt('actor','request-001'));});
 await Promise.resolve();assert.deepEqual(events,['first-work']);release();await Promise.all([first,second]);
 assert.deepEqual(events,['first-work','receipt','second']);
});

test('Period Postgres adapter holds its outer transaction while a savepoint rolls back',async()=>{
 const statements:string[]=[];let released=false;
 const client=Object.assign(new EventEmitter(),{query:async(sql:string)=>{statements.push(sql);return {rows:[],command:sql.split(' ')[0].toUpperCase()};},release:()=>{released=true;}});
 const pool={connect:async()=>client} as unknown as Pool;
 const store=new PostgresKpiPeriodStore(pool,scope);
 const outcome=await store.transaction(scope,tx=>tx.withSavepoint(async()=>{throw Error('business');}));
 assert.equal(outcome.ok,false);assert.equal(released,true);
 const relevant=statements.filter(sql=>/^(begin|commit|savepoint|rollback|release savepoint)/.test(sql));
 assert.deepEqual(relevant,['begin','savepoint period_command_work','rollback to savepoint period_command_work','release savepoint period_command_work','commit']);
 assert.ok(statements.some(sql=>sql.includes('pg_advisory_xact_lock')));
});

test('Period Postgres savepoint rollback failure aborts the outer transaction',async()=>{
 const statements:string[]=[];
 const client=Object.assign(new EventEmitter(),{query:async(sql:string)=>{statements.push(sql);if(sql.startsWith('rollback to savepoint'))throw Error('rollback-failed');return {rows:[],command:sql.split(' ')[0].toUpperCase()};},release:()=>{}});
 const store=new PostgresKpiPeriodStore({connect:async()=>client} as unknown as Pool,scope);
 await assert.rejects(store.transaction(scope,tx=>tx.withSavepoint(async()=>{throw Error('business');})),error=>{
  assert.ok(error instanceof Error);
  const causes=(error as Error & {transactionErrors?:unknown[]}).transactionErrors;
  assert.ok(causes?.some(cause=>cause instanceof Error&&cause.message==='business'));
  assert.ok(causes?.some(cause=>cause instanceof Error&&cause.message==='rollback-failed'));
  return true;
 });
 assert.equal(statements.includes('commit'),false);assert.equal(statements.at(-1),'rollback');
});

test('Period memory store refuses to publish a transaction whose authority changed in flight',async()=>{
 const store=memory();let release!:()=>void,entered!:()=>void;
 const waiting=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{entered=resolve;});
 const transaction=store.transaction(scope,async tx=>{entered();await waiting;await tx.writeReceipt('actor','request-001',receipt);});
 await ready;
 store.updateAccess(access=>{access.cutover={mode:'ENFORCED',version:1,updatedAt:'2026-11-14T00:00:00Z',updatedBy:'actor'};});
 release();await assert.rejects(transaction,/authorit|context|changed/i);
 assert.equal(await store.transaction(scope,tx=>tx.readReceipt('actor','request-001')),null);
});

test('Period Postgres transaction cooperates with both KPI and workspace writer locks in order',async()=>{
 const locks:Array<{sql:string;values:unknown}>=[];
 const client=Object.assign(new EventEmitter(),{query:async(sql:string,values?:unknown[])=>{if(sql.includes('pg_advisory_xact_lock'))locks.push({sql,values});return {rows:[],command:sql.split(' ')[0].toUpperCase()};},release:()=>{}});
 const store=new PostgresKpiPeriodStore({connect:async()=>client} as unknown as Pool,scope);
 await store.transaction(scope,async()=>null);
 assert.equal(locks.length,2);
 assert.match(locks[0].sql,/pm_workspace:kpi/);
 assert.deepEqual(locks[1].values,['pm_workspace:'+scope]);
});

test('Period Postgres distinguishes a corrupt stored receipt from an absent receipt',async()=>{
 const client=Object.assign(new EventEmitter(),{query:async(sql:string)=>sql.startsWith('select body from pm_workspace.kpi_period_receipts')?{rows:[{body:null}],command:'SELECT'}:{rows:[],command:sql.split(' ')[0].toUpperCase()},release:()=>{}});
 const store=new PostgresKpiPeriodStore({connect:async()=>client} as unknown as Pool,scope);
 await assert.rejects(store.transaction(scope,tx=>tx.readReceipt('actor','request-001')),{code:'RECEIPT_CORRUPT'});
});
