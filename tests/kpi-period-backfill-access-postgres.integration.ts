import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';

test('backfill access checks current PostgreSQL Team-read authority without writes',async()=>{
 const db=await postgresFixture(),at='2026-10-09T03:00:00Z',team='MASTER_ORDER_ALLOCATION';
 try{
  for(const [position,id,role] of [[0,'pm','PM'],[1,'alice','MEMBER'],[2,'bob','MEMBER']] as const){
   await db.admin.query('insert into pm_workspace.pm_members(scope,position,"id","name","email","googleSub","role","active","version","createdAt") values($1,$2,$3,$3,$4,$5,$6,true,1,$7)',
    ['test-scope',position,id,id+'@example.com','sub-'+id,role,at]);
  }
  for(const [id,memberTeam,role] of [['pm',team,'TEAM_PM'],['alice',team,'TEAM_MEMBER'],['bob','DEMAND_SUPPLY','TEAM_MEMBER']] as const){
   await db.admin.query('insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values($1,$2,$3,$4,$5,true,1,$6,$6,$7)',
    ['test-scope','membership-'+id,id,memberTeam,role,at,'MANUAL']);
  }
  await db.admin.query('insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values($1,$2,1,$3,$4)', ['test-scope','ENFORCED',at,'pm']);
  const svc=new KpiPeriodService(new PostgresKpiPeriodStore(db.pool,'test-scope'));
  const counts=async()=>{
   const values:number[]=[];
   for(const name of ['kpi_period_cycles','kpi_period_measurements','kpi_period_audit']){
    const result=await db.admin.query(`select count(*)::int as count from pm_workspace.${name} where scope=$1`,['test-scope']);values.push(result.rows[0].count);
   }
   return values;
  };
  const before=await counts();
  assert.deepEqual(await svc.backfillAccess('alice',team,'sub-alice'),{teamId:team,sourceState:'ready'});
  assert.deepEqual(await svc.backfillAccess('pm',team,'sub-pm'),{teamId:team,sourceState:'ready'});
  await assert.rejects(svc.catalog('alice',{teamId:team},'sub-alice'),{code:'FORBIDDEN'});
  await assert.rejects(svc.backfillAccess('bob',team,'sub-bob'),{code:'FORBIDDEN'});
  await assert.rejects(svc.backfillAccess('alice',team,'wrong-subject'),{code:'FORBIDDEN'});
  await assert.rejects(svc.backfillAccess('alice','INACTIVE','sub-alice'),{code:'FORBIDDEN'});
  await db.admin.query('update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id=$2',['test-scope','alice']);
  await assert.rejects(svc.backfillAccess('alice',team,'sub-alice'),{code:'FORBIDDEN'});
  assert.deepEqual(await counts(),before);
 }finally{await db.close();}
});
