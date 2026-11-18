import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';

const scope='synthetic-gate-boundary',at='2026-10-09T03:00:00Z';
const cycleId='synthetic-gate-cycle';
const create=(requestId:string,id=cycleId)=>({requestId,command:{type:'CREATE_KPI_CYCLE',id,
 teamId:'MASTER_ORDER_ALLOCATION',periodSchemeId:'synthetic-monthly',month:'2026-10',
 manifest:[{kpiId:101,definitionVersion:1,title:'Synthetic KPI',unit:'%',aggregation:'SUM',
  direction:'HIGHER_IS_BETTER',target:'10',weightBps:10000,editorIds:['alice'],
  slots:[{inputKey:'monthly',required:true,sourceContract:'synthetic-source'}]}]}});

test('negative control: limited direct SQL can bypass the synthetic maintenance gate and advisory locks',{timeout:180000},async()=>{
 const db=await postgresFixture();let lockHeld=false;
 try{
  for(const [position,id,role] of [[0,'pm','PM'],[1,'alice','MEMBER']] as const){
   await db.admin.query('insert into pm_workspace.pm_members(scope,position,id,name,email,"googleSub",role,active,version,"createdAt") values($1,$2,$3,$3,$4,$5,$6,true,1,$7)',
    [scope,position,id,id+'@example.invalid','synthetic-sub-'+id,role,at]);
   await db.admin.query('insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values($1,$2,$3,$4,$5,true,1,$6,$6,$7)',
    [scope,'team-'+id,id,'MASTER_ORDER_ALLOCATION',id==='pm'?'TEAM_PM':'TEAM_MEMBER',at,'MANUAL']);
  }
  await db.admin.query('insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values($1,$2,1,$3,$4)',[scope,'ENFORCED',at,'pm']);
  await db.admin.query("insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria) values(101,'Synthetic KPI','alice','MASTER&ORDER ALLOCATION','MASTER_ORDER_ALLOCATION','',10,0,'%','2026-01-01','2026-12-31','','{}'::json,1,3,'{}'::json)");
  const identity=(await db.pool.query(`select current_user as current_user,session_user as session_user,
   r.rolsuper,r.rolbypassrls,r.rolinherit,pg_has_role(current_user,'pm_kpi_server','MEMBER') as kpi_role
   from pg_roles r where r.rolname=current_user`)).rows[0];
  assert.match(identity.current_user,/^pm_test_[a-f0-9]+$/);assert.equal(identity.session_user,identity.current_user);
  assert.deepEqual({superuser:identity.rolsuper,bypass:identity.rolbypassrls,inherit:identity.rolinherit,kpiRole:identity.kpi_role},
   {superuser:false,bypass:false,inherit:true,kpiRole:true});
  const rights=(await db.pool.query(`select n.nspname as schema,c.relname as table_name,c.relrowsecurity as rls,
   pg_get_userbyid(c.relowner) as table_owner,has_table_privilege(current_user,c.oid,'UPDATE') as can_update
   from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where c.oid in ('public.kpis'::regclass,'pm_workspace.kpi_period_cycles'::regclass) order by n.nspname,c.relname`)).rows;
  assert.equal(rights.length,2);
  for(const row of rights){assert.equal(row.rls,true);assert.equal(row.can_update,true);assert.notEqual(row.table_owner,identity.current_user);}
  const policies=(await db.admin.query(`select schemaname,tablename,policyname,roles,cmd from pg_policies
   where (schemaname,tablename) in (('public','kpis'),('pm_workspace','kpi_period_cycles')) order by schemaname,tablename,policyname`)).rows;
  const triggers=(await db.admin.query(`select n.nspname as schema,c.relname as table_name,t.tgname,t.tgenabled
   from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
   where not t.tgisinternal and c.oid in ('public.kpis'::regclass,'pm_workspace.kpi_period_cycles'::regclass)
   order by n.nspname,c.relname,t.tgname`)).rows;
  console.log(JSON.stringify({phase:'synthetic-gate-identity',identity,rights,policies,triggers}));

  const service=new KpiPeriodService(new PostgresKpiPeriodStore(db.pool,scope));
  const original=create('synthetic-gate-original');
  assert.deepEqual(await service.execute('pm',original,at),{id:cycleId,version:1});
  await db.admin.query("update pm_workspace.kpi_documents set body=jsonb_set(body,'{readOnly}','true') where kind='system' and id='writes'");
  const gate=await db.admin.query("select body->>'readOnly' as value from pm_workspace.kpi_documents where kind='system' and id='writes'");
  assert.deepEqual(gate.rows,[{value:'true'}]);
  const snapshot=async()=>({
   classic:(await db.admin.query('select actual::text as actual,pm_revision from public.kpis where id=101')).rows,
   cycle:(await db.admin.query("select version,body->>'version' as body_version from pm_workspace.kpi_period_cycles where scope=$1 and id=$2",[scope,cycleId])).rows,
   counts:(await db.admin.query(`select (select count(*)::int from pm_workspace.kpi_period_receipts where scope=$1) as period_receipts,
    (select count(*)::int from pm_workspace.kpi_period_audit where scope=$1) as period_audit,
    (select count(*)::int from pm_workspace.kpi_receipts) as classic_receipts,
    (select count(*)::int from pm_workspace.kpi_audit) as classic_audit`,[scope])).rows[0]
  });
  const before=await snapshot();
  assert.deepEqual(await service.execute('pm',original,at),{id:cycleId,version:1});
  await assert.rejects(service.execute('pm',create('synthetic-gate-denied','synthetic-gate-other'),at),{code:'READ_ONLY'});
  assert.deepEqual(await snapshot(),before,'Closed gate rejects a new application request and leaves replay read-only');

  await db.admin.query('begin');lockHeld=true;
  await db.admin.query("select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))");
  await db.admin.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['pm_workspace:'+scope]);
  const runtime=await db.pool.connect();
  try{
   const verifyLocks=async()=>{
    await runtime.query('begin');
    try{
     const locks=await runtime.query("select pg_try_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0)) as kpi,pg_try_advisory_xact_lock(hashtextextended($1,0)) as workspace",['pm_workspace:'+scope]);
     assert.deepEqual(locks.rows,[{kpi:false,workspace:false}]);
    }finally{await runtime.query('rollback');}
   };
   await verifyLocks();
   await runtime.query('begin');await runtime.query("set local lock_timeout='3s'");await runtime.query("set local statement_timeout='5s'");
   const classic=await runtime.query('update public.kpis set actual=actual+1 where id=101 returning actual::text as actual');
   assert.deepEqual(classic.rows,[{actual:'1'}]);await runtime.query('commit');
   const afterClassic=await snapshot();assert.equal(afterClassic.classic[0].actual,'1');assert.deepEqual(afterClassic.cycle,before.cycle);
   assert.deepEqual(afterClassic.counts,before.counts);await verifyLocks();
   console.log(JSON.stringify({phase:'synthetic-direct-update-committed',family:'classic',before:before.classic,after:afterClassic.classic,receiptsAndAudit:afterClassic.counts,locksRemainHeld:true}));
   await runtime.query('begin');await runtime.query("set local lock_timeout='3s'");await runtime.query("set local statement_timeout='5s'");
   const period=await runtime.query("update pm_workspace.kpi_period_cycles set version=version+1,body=jsonb_set(body,'{version}',to_jsonb(version+1)) where scope=$1 and id=$2 returning version,body->>'version' as body_version",[scope,cycleId]);
   assert.deepEqual(period.rows,[{version:2,body_version:'2'}]);await runtime.query('commit');
   const afterPeriod=await snapshot();assert.deepEqual(afterPeriod.cycle,[{version:2,body_version:'2'}]);
   assert.equal(afterPeriod.classic[0].actual,'1');assert.deepEqual(afterPeriod.counts,before.counts);await verifyLocks();
   console.log(JSON.stringify({phase:'synthetic-direct-update-committed',family:'period',before:before.cycle,after:afterPeriod.cycle,receiptsAndAudit:afterPeriod.counts,locksRemainHeld:true}));
   const stillClosed=await db.admin.query("select body->>'readOnly' as value from pm_workspace.kpi_documents where kind='system' and id='writes'");
   assert.deepEqual(stillClosed.rows,[{value:'true'}]);
  }catch(error){await runtime.query('rollback').catch(()=>{});throw error;}
  finally{runtime.release();}
 }finally{
  if(lockHeld)await db.admin.query('rollback').catch(()=>{});
  await db.close();
 }
});
