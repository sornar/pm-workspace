import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import type {KpiCycleState,KpiMeasurementRevision} from '../src/domain/kpi-period-model.ts';

test('Period PostgreSQL savepoint rolls back partial facts while retaining the outer receipt and lock',async()=>{
 const db=await postgresFixture();
 try{
  const scope='test-scope',store=new PostgresKpiPeriodStore(db.pool,scope);
  const cycle={scope,id:'savepoint-cycle',teamId:'MASTER_ORDER_ALLOCATION',periodSchemeId:'synthetic',
   period:{month:'2026-10'},version:1} as KpiCycleState;
  const measurement={kpiId:101,observation:{inputKey:'monthly'},revision:1} as KpiMeasurementRevision;
  const receipt={hash:'a'.repeat(64),action:'SAVE_KPI_MEASUREMENT' as const,cycleId:cycle.id,result:{id:cycle.id,version:1}};
  let release!:()=>void,entered!:()=>void;
  const wait=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{entered=resolve;});
  const first=store.transaction(scope,async tx=>{
   const rejected=await tx.withSavepoint(async()=>{
    await tx.writeCycle(cycle);await tx.appendMeasurement(measurement,cycle.id);
    await tx.audit({scope,actorId:'actor',requestId:'request-001',cycleId:cycle.id,action:'SYNTHETIC',beforeVersion:null,afterVersion:1,at:'2026-11-14T00:00:00Z'});
    throw Error('business-rejection');
   });
   assert.equal(rejected.ok,false);await tx.writeReceipt('actor','request-001',receipt);entered();await wait;
  });
  await ready;
  let secondFinished=false;
  const second=store.transaction(scope,async tx=>{
   const observed=await tx.readReceipt('actor','request-001');secondFinished=true;return observed;
  });
  try{
   const deadline=Date.now()+3000;let waiting=false;
   while(Date.now()<deadline&&!waiting){
    const result=await db.admin.query("select exists(select 1 from pg_stat_activity where application_name='pm-kpi-integration' and wait_event_type='Lock' and wait_event='advisory') as waiting");
    waiting=result.rows[0].waiting===true;
    if(!waiting)await new Promise(resolve=>setTimeout(resolve,25));
   }
   assert.equal(waiting,true,'A second transaction must actually wait on the advisory lock');
   assert.equal(secondFinished,false);
  }finally{release();}
  await first;assert.deepEqual(await second,receipt);
  const counts=await db.admin.query(`select
   (select count(*)::int from pm_workspace.kpi_period_cycles where scope=$1) as cycles,
   (select count(*)::int from pm_workspace.kpi_period_measurements where scope=$1) as measurements,
   (select count(*)::int from pm_workspace.kpi_period_audit where scope=$1) as audit,
   (select count(*)::int from pm_workspace.kpi_period_receipts where scope=$1) as receipts`,[scope]);
  assert.deepEqual(counts.rows[0],{cycles:0,measurements:0,audit:0,receipts:1});

  // A cooperative workspace authority writer holds the same scope lock used
  // by the application. Period must wait even after acquiring its KPI lock.
  await db.admin.query('begin');
  let scopeWrite:Promise<void>|undefined;
  try{
   await db.admin.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['pm_workspace:'+scope]);
   let finished=false;
   scopeWrite=store.transaction(scope,async()=>{finished=true;});
   const deadline=Date.now()+3000;let waiting=false;
   while(Date.now()<deadline&&!waiting){
    const result=await db.admin.query("select exists(select 1 from pg_stat_activity where application_name='pm-kpi-integration' and wait_event_type='Lock' and wait_event='advisory') as waiting");
    waiting=result.rows[0].waiting===true;
    if(!waiting)await new Promise(resolve=>setTimeout(resolve,25));
   }
   assert.equal(waiting,true,'Period must wait for the cooperative workspace writer');
   assert.equal(finished,false);
  }finally{await db.admin.query('commit');}
  await scopeWrite;
 }finally{await db.close();}
});
