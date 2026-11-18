import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {readFteState} from '../server/fte-tables.ts';

const FTE_TABLES=[
 'pm_task_supporters','pm_fte_capacity_overrides','pm_fte_capacity_requests','pm_fte_plan_allocations','pm_fte_plan_requests','pm_fte_actual_entries','pm_fte_week_sheets','pm_fte_owner_reviews','pm_fte_reopen_windows'
] as const;

test('FTE migration backfills legacy Task classification without fabricating effort history',async()=>{
 const f=await postgresFixture({beforeMigration:async(name,db)=>{
  if(!name.includes('fte_plan_actual'))return;
  await db.query(`insert into public.teams(team_id,team_name,is_active,sort_order) values('FTE_TEST','FTE TEST',true,90)`);
  await db.query(`insert into pm_workspace.pm_members(scope,position,id,name,email,"googleSub",role,active,version,"createdAt") values('fte-legacy',0,'legacy_pm','Legacy PM','legacy@example.invalid','legacy-sub','PM',true,1,'2026-09-16T00:00:00Z')`);
  await db.query(`insert into pm_workspace.pm_workstreams(scope,position,id,"teamId",name,description,version,active) values('fte-legacy',0,'FTE_WS','FTE_TEST','FTE WS','',1,true)`);
  await db.query(`insert into pm_workspace.pm_projects(scope,position,id,title,description,"ownerId","startDate","dueDate",archived,version,"createdAt","updatedAt") values('fte-legacy',0,'legacy_project','Legacy Project','','legacy_pm',null,null,false,1,'2026-09-16T00:00:00Z','2026-09-16T00:00:00Z')`);
  await db.query(`insert into pm_workspace.pm_tasks(scope,position,id,title,description,workstream,"projectId","ownerId",priority,"dueDate",status,"requiresReview",version,"createdBy","createdAt","updatedAt") values
   ('fte-legacy',0,'legacy_bau','Legacy BAU','','FTE_WS',null,'legacy_pm','NORMAL',null,'NOT_STARTED',false,1,'legacy_pm','2026-09-16T00:00:00Z','2026-09-16T00:00:00Z'),
   ('fte-legacy',1,'legacy_project_task','Legacy Project Task','','FTE_WS','legacy_project','legacy_pm','NORMAL',null,'NOT_STARTED',false,1,'legacy_pm','2026-09-16T00:00:00Z','2026-09-16T00:00:00Z')`);
 }});
 try{
  const member=await f.admin.query(`select "defaultWeeklyCapacityHours" from pm_workspace.pm_members where scope='fte-legacy' and id='legacy_pm'`);
  assert.equal(member.rows[0].defaultWeeklyCapacityHours,null);
  const tasks=await f.admin.query(`select id,"workType","estimatedHours" from pm_workspace.pm_tasks where scope='fte-legacy' order by id`);
  assert.deepEqual(tasks.rows.map(r=>[r.id,r.workType,r.estimatedHours]),[['legacy_bau','BAU',null],['legacy_project_task','PROJECT',null]]);
  for(const table of FTE_TABLES){
   const rows=await f.admin.query(`select * from pm_workspace.${table} where scope='fte-legacy'`);
   assert.equal(rows.rowCount,0,`${table} must not fabricate history`);
  }
  await f.admin.query("insert into pm_workspace.pm_fte_plan_allocations(scope,id,member_id,week_start,work_type,planned_hours,version,created_by,created_at,updated_at) values('fte-legacy','date-check','legacy_pm','2026-09-14','BAU',8,1,'legacy_pm',now(),now())");
  const login=new URL(f.runtimeUrl).username;assert.match(login,/^pm_test_[a-f0-9]+$/);
  await f.admin.query(`grant pm_workspace_writer to ${login}`);
  const restored=await readFteState(f.pool,'fte-legacy');
  assert.equal(restored.planAllocations[0].weekStart,'2026-09-14');
 }finally{await f.close();}
});
