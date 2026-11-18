import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import type {KpiPeriodStore,KpiPeriodTransaction} from '../server/kpi-period-store.ts';
import {DomainError} from '../src/domain/validation.ts';

const scope='test-scope',at='2026-10-09T03:00:00Z',team='MASTER_ORDER_ALLOCATION';
const create=(id:string)=>({requestId:'create-'+id,command:{type:'CREATE_KPI_CYCLE',id,teamId:team,
 periodSchemeId:id,month:'2026-10',manifest:[{kpiId:101,definitionVersion:1,title:'Quality',unit:'%',aggregation:'RATIO_OF_SUMS',
 direction:'HIGHER_IS_BETTER',target:'99.5',weightBps:10000,editorIds:['alice'],slots:[{inputKey:'monthly',required:true,sourceContract:'certified-monthly'}]}]}});
const save=(id:string,requestId:string,version:number)=>({requestId,cycleId:id,command:{type:'SAVE_KPI_MEASUREMENT',version,kpiId:101,
 observation:{inputKey:'monthly',sourceKey:'source-'+id,numerator:'99',denominator:'100'},
 evidence:{reference:'fixture:synthetic',contentHash:'a'.repeat(64)},attested:true,reason:''}});

test('Period PostgreSQL commits one bound terminal result under competing attempts and rolls back partial effects',async()=>{
 const db=await postgresFixture();
 try{
  for(const [position,id,role] of [[0,'pm','PM'],[1,'alice','MEMBER']] as const){
   await db.admin.query('insert into pm_workspace.pm_members(scope,position,"id","name","email","googleSub","role","active","version","createdAt") values($1,$2,$3,$3,$4,$5,$6,true,1,$7)',
    [scope,position,id,id+'@example.com','sub-'+id,role,at]);
   await db.admin.query('insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values($1,$2,$3,$4,$5,true,1,$6,$6,$7)',
    [scope,'membership-'+id,id,team,id==='pm'?'TEAM_PM':'TEAM_MEMBER',at,'MANUAL']);
  }
  await db.admin.query('insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values($1,$2,1,$3,$4)',[scope,'ENFORCED',at,'pm']);
  await db.admin.query("insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria) values(101,'Quality','alice','MASTER&ORDER ALLOCATION','MASTER_ORDER_ALLOCATION','',99.5,0,'%','2026-01-01','2026-12-31','', '{}'::json,1,3, '{}'::json)");
  const store=new PostgresKpiPeriodStore(db.pool,scope),service=new KpiPeriodService(store);
  for(const id of ['cycle-a','cycle-b','cycle-c'])await service.execute('pm',create(id),at,'sub-pm');

  async function race(id:string,rejectionFirst:boolean){
   const requestId='race-'+id,first=save(id,requestId,rejectionFirst?2:1),second=save(id,requestId,rejectionFirst?1:2);
   let release!:()=>void,entered!:()=>void;
   const gate=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{entered=resolve;});
   const gated:KpiPeriodStore={scope,transaction:<T>(transactionScope:string,work:(tx:KpiPeriodTransaction)=>Promise<T>)=>
    store.transaction(transactionScope,tx=>work({...tx,withSavepoint:async callback=>{entered();await gate;return tx.withSavepoint(callback);}}))};
   const observed=<T>(promise:Promise<T>)=>promise.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
   const a=observed(new KpiPeriodService(gated).execute('alice',first,at,'sub-alice'));await ready;
   const b=observed(service.execute('alice',second,at,'sub-alice'));
   try{
    const deadline=Date.now()+3000;let waiting=false;
    while(Date.now()<deadline&&!waiting){
     const result=await db.admin.query("select exists(select 1 from pg_stat_activity where application_name='pm-kpi-integration' and wait_event_type='Lock' and wait_event='advisory') as waiting");
     waiting=result.rows[0].waiting===true;if(!waiting)await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal(waiting,true,'Competing attempt must reach the advisory lock');
   }finally{release();}
   const [one,two]=await Promise.all([a,b]);assert.equal(two.ok,false);
   if(!two.ok)assert.equal(two.error.code,'IDEMPOTENCY_CONFLICT');
   if(rejectionFirst){assert.equal(one.ok,false);if(!one.ok){assert.equal(one.error.code,'CONFLICT');assert.equal(one.error.outcome,'rejected');}}
   else {assert.equal(one.ok,true);if(one.ok)assert.deepEqual(one.value,{id,version:2});}
   assert.equal((await service.boundOutcome('alice',first,'sub-alice')).status,rejectionFirst?'rejected':'completed');
  }
  await race('cycle-a',true);await race('cycle-b',false);

  const failing:KpiPeriodStore={scope,transaction:<T>(transactionScope:string,work:(tx:KpiPeriodTransaction)=>Promise<T>)=>
   store.transaction(transactionScope,tx=>work({...tx,audit:async()=>{throw new DomainError('CONFLICT','Synthetic late conflict.',409);}}))};
  const partial=save('cycle-c','partial-rollback-001',1);
  await assert.rejects(new KpiPeriodService(failing).execute('alice',partial,at,'sub-alice'),{code:'CONFLICT'});
  assert.equal((await service.boundOutcome('alice',partial,'sub-alice')).status,'rejected');
  assert.equal((await service.detail('alice','cycle-c')).version,1);
  const counts=await db.admin.query('select (select count(*)::int from pm_workspace.kpi_period_measurements where scope=$1) as measurements,(select count(*)::int from pm_workspace.kpi_period_audit where scope=$1) as audit',[scope]);
  assert.deepEqual(counts.rows[0],{measurements:1,audit:4});
  await db.admin.query('update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id=$2',[scope,'alice']);
  await assert.rejects(service.boundOutcome('alice',partial,'sub-alice'),{code:'FORBIDDEN'});
 }finally{await db.close();}
});
