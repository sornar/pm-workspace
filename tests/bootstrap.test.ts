import test from 'node:test';
import assert from 'node:assert/strict';
import {httpHarness} from './http-harness.ts';
import {fixture} from './fixtures.ts';
import {PostgresBootstrapReadRepository,publicBootstrapScope} from '../server/bootstrap.ts';
import {PostgresTaskContextReadRepository} from '../server/task-context.ts';
import {actorScope,type ActorScope} from '../src/domain/access.ts';
import {canRetainWorkspaceReads,workspaceFeatureEnabled} from '../src/domain/workspace-bootstrap.ts';

test('adding a workstream preserves the active import but losing or moving one invalidates old reads',()=>{
 const previous={identity:'scope-a',workstreamTeams:new Map([['design','a'],['support','b']])};
 const expanded={...previous,workstreamTeams:new Map([['launch','a'],...previous.workstreamTeams])};
 assert.equal(canRetainWorkspaceReads(previous,expanded),true);
 assert.equal(canRetainWorkspaceReads(expanded,previous),false);
 assert.equal(canRetainWorkspaceReads(previous,{...expanded,identity:'scope-b'}),false);
 assert.equal(canRetainWorkspaceReads(previous,{...expanded,workstreamTeams:new Map([['launch','a'],['support','b']])}),false);
 assert.equal(canRetainWorkspaceReads(previous,{...expanded,workstreamTeams:new Map(expanded.workstreamTeams).set('design','b')}),false);
});

test('store-backed feature flags require an explicit boolean true',()=>{
 for(const feature of ['kpiPeriods','recurringBau'] as const){
  assert.equal(workspaceFeatureEnabled({[feature]:true},feature),true);
  for(const features of [undefined,null,{},true,{[feature]:false},{[feature]:'false'},{[feature]:1},Object.create({[feature]:true})]){
   assert.equal(workspaceFeatureEnabled(features,feature),false);
  }
 }
});

test('public bootstrap scope is deterministic and contains no mutable authority collections',()=>{
 const state=fixture(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor);
 const view=publicBootstrapScope(scope);
 assert.equal(view.memberId,'alice');
 assert.deepEqual(view.visibleTeamIds,[...scope.visibleTeamIds].sort());
 assert.deepEqual(view.teamRoles,[...scope.teamRoles].sort(([a],[b])=>a.localeCompare(b)).map(([teamId,role])=>({teamId,role})));
 assert.deepEqual(view.capabilities,[...scope.capabilities].sort());
 assert.equal('projectTeams' in view,false);
});

test('Postgres bootstrap read is actor-scoped and does not load the workspace aggregate',async()=>{
 const calls:Array<{text:string;params?:unknown[]}>=[];let active=0,maxActive=0;
 const db={query:async(text:string,params?:unknown[])=>{
  calls.push({text,params});active++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setImmediate(resolve));
  try{
  if(text.includes('pm_members'))return {rows:[{id:'alice',name:'Alice',email:'a@example.com',googleSub:'sub-a',role:'MEMBER',active:true,version:1,createdAt:new Date('2026-01-01T00:00:00Z'),defaultWeeklyCapacityHours:40}]};
  if(text.includes('pm_workstreams'))return {rows:[{id:'ORDERING',teamId:'TEAM_A',name:'Ordering',description:'',version:1,active:true,position:0}]};
  if(text.includes('pm_workspace_roles'))return {rows:[{id:'wr-a',member_id:'alice',role:'USER',version:1,created_at:new Date('2026-01-01T00:00:00Z'),updated_at:new Date('2026-01-01T00:00:00Z')}]};
  if(text.includes('pm_team_memberships'))return {rows:[{id:'tm-a',member_id:'alice',team_id:'TEAM_A',role:'TEAM_MEMBER',active:true,version:1,created_at:new Date('2026-01-01T00:00:00Z'),updated_at:new Date('2026-01-01T00:00:00Z'),source:'MANUAL'}]};
  if(text.includes('pm_access_cutover'))return {rows:[{mode:'ENFORCED',version:1,updated_at:new Date('2026-01-01T00:00:00Z'),updated_by:'pm'}]};
  throw new Error('unexpected query '+text);
  }finally{active--;}
 }};
 const result=await new PostgresBootstrapReadRepository(db,'workspace').read('alice');
 assert.equal(result.actor.id,'alice');assert.equal(result.workstreams[0].teamId,'TEAM_A');
 assert.deepEqual(result.access.teamMemberships.map(row=>row.memberId),['alice']);
 assert.equal(calls.some(call=>/pm_tasks|pm_projects|pm_activity|pm_fte_/i.test(call.text)),false);
 assert.equal(calls.every(call=>call.params?.[0]==='workspace'),true);
 assert.equal(calls.filter(call=>call.text.includes('pm_workspace_roles')||call.text.includes('pm_team_memberships')).every(call=>call.params?.[1]==='alice'),true);
 assert.equal(maxActive,1);
});


test('Postgres task context is scoped, parameterized, serialized, and avoids Task/FTE/activity aggregate reads',async()=>{
 const calls:Array<{text:string;params?:unknown[]}>=[];let active=0,maxActive=0;
 const db={query:async(text:string,params?:unknown[])=>{calls.push({text,params});active++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setImmediate(resolve));
  try{
  if(text.includes('pm_members'))return {rows:[{id:'alice',name:'Alice',email:'alice@example.com',role:'MEMBER',active:true,version:1,createdAt:new Date('2026-01-01T00:00:00Z'),defaultWeeklyCapacityHours:40}]};
  if(text.includes('pm_projects'))return {rows:[{id:'project-a',title:'A',description:'',ownerId:'alice',startDate:null,dueDate:null,archived:false,version:1,createdAt:new Date('2026-01-01T00:00:00Z'),updatedAt:new Date('2026-01-01T00:00:00Z')}]};
  if(text.includes('pm_team_memberships'))return {rows:[{id:'tm-a',member_id:'alice',team_id:'TEAM_A',role:'TEAM_PM',active:true,version:1,source:'MANUAL'}]};
  if(text.includes('pm_project_teams'))return {rows:[{id:'pt-a',project_id:'project-a',team_id:'TEAM_A',version:1}]};
  throw Error('unexpected query '+text);
  }finally{active--;}
 }};
 const scope:ActorScope={memberId:'alice',workspaceRole:'USER',teamRoles:new Map([['TEAM_A','TEAM_PM']]),visibleTeamIds:new Set(['TEAM_A']),capabilities:new Set()};
 const result=await new PostgresTaskContextReadRepository(db,'workspace').read(scope,'ENFORCED',2);
 assert.deepEqual(result.members.map(row=>row.id),['alice']);assert.deepEqual(result.projects.map(row=>row.id),['project-a']);assert.deepEqual(result.access?.manageableTeamIds,['TEAM_A']);
 assert.equal(calls.some(call=>/pm_tasks|pm_fte_|activity_events|pm_event_requests/i.test(call.text)),false);
 assert.equal(calls.every(call=>call.params?.[0]==='workspace'),true);
 assert.ok(calls.some(call=>call.params?.some(value=>Array.isArray(value)&&value.includes('TEAM_A'))));
 assert.equal(maxActive,1);
 const projectCall=calls.find(call=>call.text.includes('from pm_workspace.pm_projects'))!;assert.equal(projectCall.params?.length,4);assert.match(projectCall.text,/\$4::text\[\]/);assert.doesNotMatch(projectCall.text,/\$5/);
 const memberCall=calls.find(call=>call.text.includes('from pm_workspace.pm_members m'))!;assert.match(memberCall.text,/pm_workspace_roles/);
 const membershipCall=calls.find(call=>call.text.includes('select tm.id,tm.member_id,tm.team_id'))!;assert.equal(membershipCall.params?.length,4);assert.match(membershipCall.text,/\$4::text\[\]/);assert.match(membershipCall.text,/pm_workspace_roles/);assert.doesNotMatch(membershipCall.text,/\$6/);
});

test('GET /api/task-context is authenticated and returns catalogs without Task aggregate data',async()=>{
 const h=await httpHarness({state:fixture()});try{
  const client=h.client();assert.equal((await client.request('/api/task-context')).status,401);
  await client.request('/api/auth/config');assert.equal((await client.request('/api/auth/demo','POST',{memberId:'alice'})).status,200);
  const result=await client.request('/api/task-context');assert.equal(result.status,200);
  assert.ok(Array.isArray(result.data.members));assert.ok(Array.isArray(result.data.projects));assert.equal('tasks' in result.data,false);assert.equal('activity' in result.data,false);
 }finally{await h.close();}
});
test('GET /api/bootstrap is authenticated, narrow, and returns server-derived scope',async()=>{
 const h=await httpHarness({state:fixture()});try{
  const client=h.client();assert.equal((await client.request('/api/bootstrap')).status,401);
  await client.request('/api/auth/config');assert.equal((await client.request('/api/auth/demo','POST',{memberId:'alice'})).status,200);
  const result=await client.request('/api/bootstrap');assert.equal(result.status,200);
  assert.deepEqual(Object.keys(result.data).sort(),['actorScope','features','session','teams','workstreams']);
  assert.deepEqual(result.data.features,{scopedReads:true,workspaceBootstrap:true,workflowAutomation:true,crossTeamPortfolio:true,kpiPeriods:false,recurringBau:false});
  assert.equal(result.data.session.actor.id,'alice');assert.equal(result.data.actorScope.memberId,'alice');
  assert.equal('members' in result.data,false);assert.equal('tasks' in result.data,false);assert.equal('projects' in result.data,false);
 }finally{await h.close();}
});
