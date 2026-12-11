import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {readPmState} from '../server/postgres-state.ts';
import {PostgresTaskReadRepository,type TaskQueryConnection} from '../server/read-models/postgres-task-read.ts';
import {MemoryTaskReadRepository} from '../server/read-models/memory-task-read.ts';
import {actorScope} from '../src/domain/access.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import type {TaskQuery} from '../src/domain/task-query.ts';

const NOW=new Date('2026-09-19T01:00:00.000Z');
const base:TaskQuery={queue:'',search:'',team:'',workstream:'',owner:'',status:'',priority:'',project:'',workType:'',from:'',to:'',mine:false,limit:100,sort:'due'};

type ExplainRow={'QUERY PLAN':[{Plan:{'Total Cost':number}}]};
const planCost=(row:ExplainRow):number=>row['QUERY PLAN'][0].Plan['Total Cost'];
const planText=(row:ExplainRow):string=>JSON.stringify(row['QUERY PLAN']);

test('PostgreSQL Task read matches memory semantics and an index improves the due-order plan',async()=>{
 const f=await postgresFixture();
 try{
  const runtimeRole=new URL(f.runtimeUrl).username;await f.admin.query(`grant pm_workspace_writer to ${runtimeRole}`);
  await f.admin.query(`
   insert into pm_workspace.pm_storage(scope,source_fingerprint) values('task-read','fixture'),('task-explain','fixture');
   insert into pm_workspace.pm_members(scope,position,id,name,email,"googleSub",role,active,version,"createdAt","defaultWeeklyCapacityHours") values
    ('task-read',0,'pm','PM','pm@example.invalid','sub-pm','PM',true,1,'2026-09-01T00:00:00Z',null),
    ('task-read',1,'alice','Alice','alice@example.invalid','sub-alice','MEMBER',true,1,'2026-09-01T00:00:00Z',null),
    ('task-read',2,'bob','Bob','bob@example.invalid','sub-bob','MEMBER',true,1,'2026-09-01T00:00:00Z',null),
    ('task-explain',0,'alice','Alice','alice2@example.invalid','sub-alice-2','MEMBER',true,1,'2026-09-01T00:00:00Z',null);
   insert into pm_workspace.pm_workstreams(scope,position,id,"teamId",name,description,version,active) values
    ('task-read',0,'WS_A','DEMAND_SUPPLY','A','',1,true),('task-read',1,'WS_B','DATA_REPORT','B','',1,true),
    ('task-explain',0,'WS_A','DEMAND_SUPPLY','A','',1,true);
   insert into pm_workspace.pm_projects(scope,position,id,title,description,"ownerId","startDate","dueDate",archived,version,"createdAt","updatedAt") values
    ('task-read',0,'project-a','Project A','','pm',null,null,false,1,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z');
   insert into pm_workspace.pm_tasks(scope,position,id,title,description,workstream,"projectId","ownerId",priority,"plannedStartDate","dueDate",status,"requiresReview","workType","estimatedHours",version,"createdBy","createdAt","updatedAt") values
    ('task-read',0,'a-overdue','Alpha needle','', 'WS_A','project-a','alice','HIGH',null,'2026-09-10','BLOCKED',false,'PROJECT',2,1,'pm','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z'),
    ('task-read',1,'a-review','Review','', 'WS_A','project-a','alice','URGENT',null,'2026-09-19','IN_REVIEW',false,'PROJECT',3,1,'pm','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z'),
    ('task-read',2,'b-hidden','Hidden needle','', 'WS_B',null,'bob','NORMAL',null,'2026-09-19','IN_PROGRESS',false,'BAU',null,1,'pm','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z'),
    ('task-read',3,'a-undated','Undated','', 'WS_A',null,'bob','NORMAL',null,null,'IN_PROGRESS',false,'ADHOC',null,1,'pm','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z'),
    ('task-read',4,'a-undated-planned','Planned start without due date','', 'WS_A','project-a','alice','NORMAL','2026-09-20',null,'NOT_STARTED',false,'PROJECT',null,1,'pm','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z'),
    ('task-read',5,'a-done-undated','Done without due date','', 'WS_A','project-a','alice','NORMAL',null,null,'DONE',false,'PROJECT',null,1,'pm','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z'),
    ('task-read',6,'b-undated-hidden','Inaccessible undated task','', 'WS_B',null,'bob','NORMAL',null,null,'IN_PROGRESS',false,'BAU',null,1,'pm','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z');
   insert into pm_workspace.pm_task_hierarchy(scope,position,id,"parentId") values('task-read',0,'a-review','a-overdue');
   insert into pm_workspace.pm_workspace_roles(scope,id,member_id,role,version,created_at,updated_at) values('task-read','wr-pm','pm','WORKSPACE_ADMIN',1,now(),now());
   insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values
    ('task-read','tm-alice-a','alice','DEMAND_SUPPLY','TEAM_MEMBER',true,1,now(),now(),'MANUAL');
   insert into pm_workspace.pm_project_teams(scope,id,project_id,team_id,version,created_at) values('task-read','pt-project-a','project-a','DEMAND_SUPPLY',1,now());
   insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values('task-read','ENFORCED',2,now(),'pm');
   insert into pm_workspace.pm_tasks(scope,position,id,title,description,workstream,"projectId","ownerId",priority,"plannedStartDate","dueDate",status,"requiresReview","workType","estimatedHours",version,"createdBy","createdAt","updatedAt")
    select 'task-explain',g,'ex-'||g,'Task '||g,'','WS_A',null,'alice','NORMAL',null,date '2026-01-01'+(g%365),'IN_PROGRESS',false,'BAU',null,1,'alice','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z' from generate_series(1,12000) g;
  `);
  const state=await readPmState(f.pool,'task-read'),alice=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,alice);
  const memory=new MemoryTaskReadRepository(state,getWorkstreams(state),NOW),postgres=new PostgresTaskReadRepository(f.pool,'task-read',NOW);
  const cases:Partial<TaskQuery>[]=[
   {},{queue:'open'},{queue:'overdue'},{queue:'upcoming'},{queue:'review'},{queue:'attention'},
   {queue:'unscheduled'},{queue:'unscheduled',project:'project-a',team:'DEMAND_SUPPLY',owner:'alice'},
   {search:'needle'},{team:'DEMAND_SUPPLY'},{workstream:'WS_A'},{owner:'alice'},{status:'BLOCKED'},
   {priority:'URGENT'},{project:'project-a'},{workType:'PROJECT'},{from:'2026-09-19'},{to:'2026-09-19'},{mine:true}
  ];
  for(const partial of cases){
   const query={...base,...partial,limit:2},expected=await memory.queryTasks(scope,query),actual=await postgres.queryTasks(scope,query);
   assert.deepEqual(actual,expected,JSON.stringify(partial));
   if(expected.nextCursor){
    assert.deepEqual(await postgres.queryTasks(scope,{...query,cursor:expected.nextCursor}),await memory.queryTasks(scope,{...query,cursor:expected.nextCursor}),`cursor ${JSON.stringify(partial)}`);
   }
  }

  const firstUndated=await postgres.queryTasks(scope,{...base,queue:'unscheduled',limit:1});
  assert.equal(firstUndated.total,2);
  assert.equal(firstUndated.nextCursor,'a-undated');
  const secondUndated=await postgres.queryTasks(scope,{...base,queue:'unscheduled',limit:1,cursor:firstUndated.nextCursor!});
  assert.deepEqual(secondUndated.items.map(row=>row.id),['a-undated-planned']);
  assert.equal(secondUndated.nextCursor,null);

  const explainScope={...scope,visibleTeamIds:new Set(['DEMAND_SUPPLY']),teamRoles:new Map([['DEMAND_SUPPLY','TEAM_MEMBER' as const]])};
  let pageSql='',pageParams:unknown[]=[];
  const capture:TaskQueryConnection={query:async(text,params=[])=>{if(text.includes('with cursor_row')){pageSql=text;pageParams=params;}return f.pool.query(text,params);}};
  await new PostgresTaskReadRepository(capture,'task-explain',NOW).queryTasks(explainScope,{...base,limit:50});
  const migratedIndex=await f.admin.query("select to_regclass('pm_workspace.pm_tasks_scope_due_position')::text as name");
  assert.equal(migratedIndex.rows[0]?.name,'pm_workspace.pm_tasks_scope_due_position');
  await f.admin.query('drop index pm_workspace.pm_tasks_scope_due_position');
  await f.admin.query('analyze pm_workspace.pm_tasks');
  const before=(await f.pool.query<ExplainRow>('explain (format json) '+pageSql,pageParams)).rows[0];
  await f.admin.query('create index pm_tasks_scope_due_position on pm_workspace.pm_tasks(scope,"dueDate",position)');
  await f.admin.query('analyze pm_workspace.pm_tasks');
  const after=(await f.pool.query<ExplainRow>('explain (format json) '+pageSql,pageParams)).rows[0];
  assert.ok(planCost(after)<planCost(before),`expected due-order index to reduce planner cost: before=${planCost(before)} after=${planCost(after)}`);
  assert.match(planText(after),/pm_tasks_scope_due_position/);
  console.info(JSON.stringify({taskReadExplain:{beforeCost:planCost(before),afterCost:planCost(after),index:'pm_tasks_scope_due_position'}}));
 }finally{await f.close();}
});
