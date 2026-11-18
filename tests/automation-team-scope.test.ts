import test from 'node:test';
import assert from 'node:assert/strict';
import {actorScope} from '../src/domain/access.ts';
import {applyAutomationCommand} from '../src/domain/automation.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {createAutomationRuntime} from '../server/automation-runtime.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {httpHarness} from './http-harness.ts';
import {fixture,member,task,NOW} from './fixtures.ts';
import type {State} from '../src/domain/model.ts';

const TEAM_A='TEAM_A',TEAM_B='TEAM_B';
const WORKSTREAM_A='WS_A',WORKSTREAM_B='WS_B';

function scopedState():State{
 const state=fixture();
 state.members.push(member('teamPmA'),member('teamPmB'));
 state.current=[
  {id:'ws-a',kind:'workstream',entityId:WORKSTREAM_A,body:{id:WORKSTREAM_A,teamId:TEAM_A,name:'A',description:'',version:1}},
  {id:'ws-b',kind:'workstream',entityId:WORKSTREAM_B,body:{id:WORKSTREAM_B,teamId:TEAM_B,name:'B',description:'',version:1}}
 ];
 state.access={
  workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
  teamMemberships:[
   {id:'tm-a-pm',memberId:'teamPmA',teamId:TEAM_A,role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
   {id:'tm-b-pm',memberId:'teamPmB',teamId:TEAM_B,role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
   {id:'tm-a-owner',memberId:'alice',teamId:TEAM_A,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
   {id:'tm-b-owner',memberId:'bob',teamId:TEAM_B,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}
  ],
  projectTeams:[],
  cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}
 };
 state.automation=emptyAutomationState();
 return state;
}

const createRule=(teamId:string|null)=>({
 type:'CREATE_AUTOMATION_RULE' as const,
 teamId,
 name:teamId?`Team rule ${teamId}`:'Workspace rule',
 condition:{type:'TASK_DUE_IN' as const,days:1},
 effects:[{type:'IN_APP' as const,audience:'OWNER' as const}]
});

test('Team PM manages automation only for an assigned Team while workspace rules remain Workspace Admin-only',()=>{
 const state=scopedState(),teamPm=state.members.find(row=>row.id==='teamPmA')!,scope=actorScope(state.access,teamPm);
 const created=applyAutomationCommand(state,teamPm,createRule(TEAM_A),NOW,{actorScope:scope} as any);
 const rule=created.changes.rule as {id:string;teamId:string|null;version:number};
 assert.equal(rule.teamId,TEAM_A);
 assert.throws(()=>applyAutomationCommand(state,teamPm,createRule(TEAM_B),NOW,{actorScope:scope} as any),/FORBIDDEN/);
 assert.throws(()=>applyAutomationCommand(state,teamPm,createRule(null),NOW,{actorScope:scope} as any),/FORBIDDEN/);
 const updated=applyAutomationCommand((created as any).state??state,teamPm,{type:'UPDATE_AUTOMATION_RULE',id:rule.id,version:1,patch:{enabled:true}},NOW,{actorScope:scope} as any);
 assert.equal(updated.result.version,2);
});

test('Team-scoped runtime matches only that Team and PM recipients stay inside the rule scope',async()=>{
 const state=scopedState();
 state.tasks=[
  task('task-a','alice',{workstream:WORKSTREAM_A,dueDate:'2026-09-12'}),
  task('task-b','bob',{workstream:WORKSTREAM_B,dueDate:'2026-09-12'})
 ];
 state.automation!.rules.push({
  id:'rule-a',teamId:TEAM_A,name:'Team A due today',enabled:true,condition:{type:'TASK_DUE_IN',days:0},effects:[{type:'IN_APP',audience:'BOTH'}],
  version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null
 } as any);
 const repo=new Repository(new MemoryStore(state)),runtime=createAutomationRuntime(repo,'workspace-test');
 const run=await runtime.tick(NOW),after=await repo.read();
 assert.equal(run.subjectsMatched,1);
 assert.deepEqual(after.automation!.occurrences.map(row=>row.subjectKey),['task:task-a']);
 assert.deepEqual(after.automation!.notifications.map(row=>row.recipientId).sort(),['alice','pm','teamPmA']);
});

test('HTTP derives automation Team scope server-side and keeps workspace endpoints private to Workspace Admin',async()=>{
 const state=scopedState();
 state.automation!.rules.push(
  {id:'workspace-rule',teamId:null,name:'Workspace',enabled:false,condition:{type:'TASK_DUE_IN',days:1},effects:[{type:'IN_APP',audience:'OWNER'}],version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null},
  {id:'team-a-rule',teamId:TEAM_A,name:'Team A',enabled:false,condition:{type:'TASK_DUE_IN',days:1},effects:[{type:'IN_APP',audience:'OWNER'}],version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null},
  {id:'team-b-rule',teamId:TEAM_B,name:'Team B',enabled:false,condition:{type:'TASK_DUE_IN',days:1},effects:[{type:'IN_APP',audience:'OWNER'}],version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null}
 );
 const h=await httpHarness({state});
 try{
  const teamPm=h.client();await teamPm.login('teamPmA');
  const listed=await teamPm.request('/api/automation/rules');assert.equal(listed.status,200);assert.deepEqual(listed.data.items.map((row:{id:string})=>row.id),['team-a-rule']);
  assert.equal((await teamPm.request('/api/automation/endpoints')).status,403);
  const create=async(teamId:string|null,requestId:string)=>teamPm.request('/api/commands','POST',{requestId,command:createRule(teamId)});
  assert.equal((await create(TEAM_A,'team-a-create')).status,200);
  assert.equal((await create(TEAM_B,'team-b-create')).status,403);
  assert.equal((await create(null,'workspace-create')).status,403);
  const memberClient=h.client();await memberClient.login('alice');assert.equal((await memberClient.request('/api/automation/rules')).status,403);
 }finally{await h.close();}
});
