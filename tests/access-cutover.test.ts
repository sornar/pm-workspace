import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {accessCutoverPreflight} from '../src/domain/project-scope.ts';
import {validateState} from '../src/domain/state-validation.ts';
import type {State,TeamDefinition} from '../src/domain/model.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
import {envelope,member,NOW,task} from './fixtures.ts';

const TEAMS:TeamDefinition[]=[{id:'TEAM_A',name:'A',sortOrder:1,active:true},{id:'TEAM_B',name:'B',sortOrder:2,active:true}];
const baseState=():State=>({
 members:[member('pm','PM'),member('alice'),member('bob')],
 projects:[{id:'project1',title:'Project 1',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW}],
 tasks:[task('taskA','alice',{projectId:'project1',workstream:'WS_A'})],links:[],updates:[],activity:[],fte:emptyFteState(),
 current:[
  {id:'cur-ws-a',kind:'workstream',entityId:'WS_A',body:{id:'WS_A',teamId:'TEAM_A',name:'A',description:'',version:1}},
  {id:'cur-ws-b',kind:'workstream',entityId:'WS_B',body:{id:'WS_B',teamId:'TEAM_B',name:'B',description:'',version:1}}
 ],
 access:{
  workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
  teamMemberships:[],projectTeams:[],cutover:{mode:'COMPATIBILITY',version:1,updatedAt:NOW,updatedBy:'pm'}
 }
});

test('cutover preflight reports unresolved active members and only active Project scope gaps',()=>{
 const state=baseState();
 state.projects.push({id:'archived1',title:'Archived',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:true,version:1,createdAt:NOW,updatedAt:NOW});
 state.tasks.push(task('archivedTask','alice',{projectId:'archived1',workstream:'WS_B',status:'DONE'}));
 const report=accessCutoverPreflight(state);
 assert.deepEqual(report.unresolvedMembers,['alice','bob']);
 assert.deepEqual(report.unscopedProjects,['project1']);
 assert.deepEqual(report.invalidProjectTasks,['taskA']);
 assert.equal(report.lastAdminSafe,true);
});

test('Workspace Admin can resolve memberships/scopes and ENFORCED cutover is rejected until preflight is clean',()=>{
 let state=baseState();
 assert.throws(()=>applyCommand(state,'pm',envelope({type:'SET_ACCESS_CUTOVER_MODE',version:1,mode:'ENFORCED'} as never,'cutover-dirty'),NOW,TEAMS),/ACCESS_PREFLIGHT/);
 state=applyCommand(state,'pm',envelope({type:'SET_MEMBER_TEAM_ROLE',memberId:'alice',teamId:'TEAM_A',expectedVersion:null,role:'TEAM_MEMBER',active:true} as never,'member-a'),NOW,TEAMS).state;
 state=applyCommand(state,'pm',envelope({type:'SET_MEMBER_TEAM_ROLE',memberId:'bob',teamId:'TEAM_B',expectedVersion:null,role:'TEAM_MEMBER',active:true} as never,'member-b'),NOW,TEAMS).state;
 state=applyCommand(state,'pm',envelope({type:'SET_PROJECT_TEAMS',projectId:'project1',expectedTeamIds:[],teamIds:['TEAM_A']} as never,'project-scope'),NOW,TEAMS).state;
 assert.deepEqual(accessCutoverPreflight(state),{unresolvedMembers:[],unscopedProjects:[],invalidProjectTasks:[],lastAdminSafe:true});
 const enforced=applyCommand(state,'pm',envelope({type:'SET_ACCESS_CUTOVER_MODE',version:1,mode:'ENFORCED'} as never,'cutover-clean'),NOW,TEAMS).state;
 assert.equal(enforced.access?.cutover?.mode,'ENFORCED');
 assert.equal(enforced.access?.cutover?.version,2);
});

test('Team PM may administer membership only inside an assigned Team after enforcement',()=>{
 const state=baseState();
 state.access!.teamMemberships=[
  {id:'tm-pm-a',memberId:'alice',teamId:'TEAM_A',role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
  {id:'tm-bob-b',memberId:'bob',teamId:'TEAM_B',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}
 ];
 state.access!.projectTeams=[{id:'pt-a',projectId:'project1',teamId:'TEAM_A',version:1,createdAt:NOW}];
 state.access!.cutover={mode:'ENFORCED',version:2,updatedAt:NOW,updatedBy:'pm'};
 const sameTeam=applyCommand(state,'alice',envelope({type:'SET_MEMBER_TEAM_ROLE',memberId:'bob',teamId:'TEAM_A',expectedVersion:null,role:'TEAM_MEMBER',active:true} as never,'team-pm-same'),NOW,TEAMS).state;
 assert.equal(sameTeam.access!.teamMemberships.some(row=>row.memberId==='bob'&&row.teamId==='TEAM_A'&&row.active),true);
 assert.throws(()=>applyCommand(sameTeam,'alice',envelope({type:'SET_MEMBER_TEAM_ROLE',memberId:'bob',teamId:'TEAM_B',expectedVersion:1,role:'TEAM_PM',active:true} as never,'team-pm-other'),NOW,TEAMS),/FORBIDDEN/);
});

test('Team PM manages Workstreams only inside an assigned Team after enforcement',()=>{
 const state=baseState();
 state.access!.teamMemberships=[
  {id:'tm-pm-a',memberId:'alice',teamId:'TEAM_A',role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
  {id:'tm-bob-b',memberId:'bob',teamId:'TEAM_B',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}
 ];
 state.access!.projectTeams=[{id:'pt-a',projectId:'project1',teamId:'TEAM_A',version:1,createdAt:NOW}];
 state.access!.cutover={mode:'ENFORCED',version:2,updatedAt:NOW,updatedBy:'pm'};
 const created=applyCommand(state,'alice',envelope({type:'CREATE_WORKSTREAM',teamId:'TEAM_A',name:'Scoped'} as never,'team-pm-workstream'),NOW,TEAMS).state;
 assert.equal(created.current?.some(row=>row.kind==='workstream'&&row.body.name==='Scoped'),true);
 assert.throws(()=>applyCommand(created,'alice',envelope({type:'CREATE_WORKSTREAM',teamId:'TEAM_B',name:'Outside'} as never,'team-pm-other-workstream'),NOW,TEAMS),/FORBIDDEN/);
 assert.throws(()=>applyCommand(created,'alice',envelope({type:'SET_WORKSTREAM_ACTIVE',id:'WS_B',version:1,active:false} as never,'team-pm-other-toggle'),NOW,TEAMS),/FORBIDDEN/);
});

test('ENFORCED access no longer promotes an unassigned legacy PM to Workspace Admin',()=>{
 const state=baseState();
 state.members.push(member('legacyPm','PM'));
 state.access!.cutover={mode:'ENFORCED',version:2,updatedAt:NOW,updatedBy:'pm'};
 assert.throws(()=>applyCommand(state,'legacyPm',envelope({type:'SET_ACCESS_CUTOVER_MODE',version:2,mode:'COMPATIBILITY'} as never,'legacy-pm'),NOW,TEAMS),/FORBIDDEN/);
});

test('ENFORCED last-admin safety follows explicit Workspace Admin assignment, not the legacy PM field',()=>{
 const state=baseState(),admin=state.members.find(row=>row.id==='pm')!;state.current=state.current?.map(row=>({...row,id:`${row.kind}:${row.entityId}`}));admin.role='MEMBER';state.access!.cutover={mode:'ENFORCED',version:2,updatedAt:NOW,updatedBy:admin.id};
 state.access!.teamMemberships=[{id:'tm-alice-a',memberId:'alice',teamId:'TEAM_A',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},{id:'tm-bob-b',memberId:'bob',teamId:'TEAM_B',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}];
 state.access!.projectTeams=[{id:'pt-a',projectId:'project1',teamId:'TEAM_A',version:1,createdAt:NOW}];state.projects[0].ownerId='alice';
 assert.doesNotThrow(()=>validateState(state));
 assert.throws(()=>applyCommand(state,admin.id,envelope({type:'UPDATE_MEMBER',id:admin.id,version:admin.version,active:false},'disable-last-workspace-admin'),NOW,TEAMS),/LAST_WORKSPACE_ADMIN/);
 const second=member('second-admin');state.members.push(second);state.access!.workspaceRoles.push({id:'wr-second',memberId:second.id,role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 assert.doesNotThrow(()=>applyCommand(state,admin.id,envelope({type:'UPDATE_MEMBER',id:admin.id,version:admin.version,active:false},'disable-admin-with-backup'),NOW,TEAMS));
});
