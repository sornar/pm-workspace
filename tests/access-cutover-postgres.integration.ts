import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {readPmState} from '../server/postgres-state.ts';
import {accessCutoverPreflight} from '../src/domain/project-scope.ts';
import {actorScope} from '../src/domain/access.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {envelope} from './fixtures.ts';
import type {TeamDefinition} from '../src/domain/model.ts';

const SCOPE='compat-rehearsal';
const NOW='2026-09-19T00:00:00.000Z';
const TEAMS:TeamDefinition[]=[
 {id:'REHEARSAL_A',name:'Rehearsal A',sortOrder:101,active:true},
 {id:'REHEARSAL_B',name:'Rehearsal B',sortOrder:102,active:true},
 {id:'REHEARSAL_OFF',name:'Rehearsal Off',sortOrder:103,active:false}
];

test('real PostgreSQL compatibility migration preserves broad legacy access and cutover preflight is reversible',async()=>{
 const f=await postgresFixture({beforeMigration:async(name,db)=>{
  if(name!=='20260922090000_multi_team_access.sql')return;
  await db.query(`
   insert into public.teams(team_id,team_name,sort_order,is_active) values
    ('REHEARSAL_A','Rehearsal A',101,true),
    ('REHEARSAL_B','Rehearsal B',102,true),
    ('REHEARSAL_OFF','Rehearsal Off',103,false);
   insert into pm_workspace.pm_storage(scope,source_fingerprint) values('${SCOPE}','legacy-production-snapshot');
   insert into pm_workspace.pm_members(scope,position,id,name,email,"googleSub",role,active,version,"createdAt","defaultWeeklyCapacityHours") values
    ('${SCOPE}',0,'legacy_pm','Legacy PM','legacy.pm@example.invalid','sub-legacy-pm','PM',true,1,'${NOW}',null),
    ('${SCOPE}',1,'alice','Alice','alice@example.invalid','sub-alice-compat','MEMBER',true,1,'${NOW}',null),
    ('${SCOPE}',2,'retired','Retired','retired@example.invalid','sub-retired-compat','MEMBER',false,1,'${NOW}',null);
   insert into pm_workspace.pm_projects(scope,position,id,title,description,"ownerId","startDate","dueDate",archived,version,"createdAt","updatedAt") values
    ('${SCOPE}',0,'active_project','Active Project','','legacy_pm',null,'2026-12-31',false,1,'${NOW}','${NOW}'),
    ('${SCOPE}',1,'archived_project','Archived Project','','legacy_pm',null,'2026-08-31',true,1,'${NOW}','${NOW}');
   insert into pm_workspace.pm_workstreams(scope,position,id,"teamId",name,description,version,active) values
    ('${SCOPE}',0,'WS_A','REHEARSAL_A','Workstream A','',1,true),
    ('${SCOPE}',1,'WS_B','REHEARSAL_B','Workstream B','',1,true);
   insert into pm_workspace.pm_tasks(scope,position,id,title,description,workstream,"projectId","ownerId",priority,"plannedStartDate","dueDate",status,"requiresReview","workType","estimatedHours",version,"createdBy","createdAt","updatedAt") values
    ('${SCOPE}',0,'task_a','Task A','','WS_A','active_project','alice','NORMAL',null,'2026-12-01','NOT_STARTED',false,'PROJECT',2,1,'legacy_pm','${NOW}','${NOW}');
  `);
 }});
 try{
  const access=await f.admin.query(`select mode,version from pm_workspace.pm_access_cutover where scope=$1`,[SCOPE]);
  assert.deepEqual(access.rows,[{mode:'COMPATIBILITY',version:1}]);

  const roles=await f.admin.query(`select member_id,role from pm_workspace.pm_workspace_roles where scope=$1 order by member_id`,[SCOPE]);
  assert.deepEqual(roles.rows,[{member_id:'legacy_pm',role:'WORKSPACE_ADMIN'}]);

  const memberships=await f.admin.query(`select member_id,team_id,role,active from pm_workspace.pm_team_memberships where scope=$1 order by member_id,team_id`,[SCOPE]);
  assert.deepEqual(memberships.rows,[
   {member_id:'alice',team_id:'REHEARSAL_A',role:'TEAM_MEMBER',active:true},
   {member_id:'alice',team_id:'REHEARSAL_B',role:'TEAM_MEMBER',active:true},
   {member_id:'legacy_pm',team_id:'REHEARSAL_A',role:'TEAM_MEMBER',active:true},
   {member_id:'legacy_pm',team_id:'REHEARSAL_B',role:'TEAM_MEMBER',active:true}
  ]);

  const projectTeams=await f.admin.query(`select project_id,team_id from pm_workspace.pm_project_teams where scope=$1 order by project_id,team_id`,[SCOPE]);
  assert.deepEqual(projectTeams.rows,[
   {project_id:'active_project',team_id:'REHEARSAL_A'},
   {project_id:'active_project',team_id:'REHEARSAL_B'}
  ]);

  const state=await readPmState(f.admin,SCOPE),alice=state.members.find(row=>row.id==='alice')!;
  assert.equal(state.access?.cutover?.mode,'COMPATIBILITY');
  assert.deepEqual([...actorScope(state.access,alice).visibleTeamIds].sort(),['REHEARSAL_A','REHEARSAL_B']);
  assert.deepEqual(accessCutoverPreflight(state),{unresolvedMembers:[],unscopedProjects:[],invalidProjectTasks:[],lastAdminSafe:true});

  const dirty=structuredClone(state);dirty.access!.teamMemberships=dirty.access!.teamMemberships.filter(row=>row.memberId!=='alice');
  assert.deepEqual(accessCutoverPreflight(dirty).unresolvedMembers,['alice']);
  assert.throws(()=>applyCommand(dirty,'legacy_pm',envelope({type:'SET_ACCESS_CUTOVER_MODE',version:1,mode:'ENFORCED'} as never,'dirty-rehearsal'),NOW,TEAMS),/ACCESS_PREFLIGHT/);

  const enforced=applyCommand(state,'legacy_pm',envelope({type:'SET_ACCESS_CUTOVER_MODE',version:1,mode:'ENFORCED'} as never,'clean-rehearsal'),NOW,TEAMS).state;
  assert.equal(enforced.access?.cutover?.mode,'ENFORCED');
  assert.deepEqual([...actorScope(enforced.access,alice).visibleTeamIds].sort(),['REHEARSAL_A','REHEARSAL_B']);
  const rolledBack=applyCommand(enforced,'legacy_pm',envelope({type:'SET_ACCESS_CUTOVER_MODE',version:2,mode:'COMPATIBILITY'} as never,'rollback-rehearsal'),NOW,TEAMS).state;
  assert.equal(rolledBack.access?.cutover?.mode,'COMPATIBILITY');
 }finally{await f.close();}
});
