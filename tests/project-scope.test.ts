import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {projectTeamIds,validateProjectTaskTeam} from '../src/domain/project-scope.ts';
import type {State,TeamDefinition} from '../src/domain/model.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
import {envelope,member,NOW,task} from './fixtures.ts';

const TEAMS:TeamDefinition[]=[{id:'TEAM_A',name:'A',sortOrder:1,active:true},{id:'TEAM_B',name:'B',sortOrder:2,active:true}];
const accessRows=(mode:'COMPATIBILITY'|'ENFORCED')=>({
 workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN' as const,version:1,createdAt:NOW,updatedAt:NOW}],
 teamMemberships:[{id:'tm-alice-a',memberId:'alice',teamId:'TEAM_A',role:'TEAM_MEMBER' as const,active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL' as const}],
 projectTeams:[{id:'pt-b',projectId:'project1',teamId:'TEAM_B',version:1,createdAt:NOW},{id:'pt-a',projectId:'project1',teamId:'TEAM_A',version:1,createdAt:NOW}],
 cutover:{mode,version:1,updatedAt:NOW,updatedBy:'pm'}
});

const scopedState=(mode:'COMPATIBILITY'|'ENFORCED'='COMPATIBILITY'):State=>({
 members:[member('pm','PM'),member('alice'),member('bob')],
 projects:[{id:'project1',title:'Project 1',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW}],
 tasks:[task('taskA','alice',{projectId:'project1',workstream:'WS_A'})],links:[],updates:[],activity:[],fte:emptyFteState(),
 current:[
  {id:'cur-ws-a',kind:'workstream',entityId:'WS_A',body:{id:'WS_A',teamId:'TEAM_A',name:'A',description:'',version:1}},
  {id:'cur-ws-b',kind:'workstream',entityId:'WS_B',body:{id:'WS_B',teamId:'TEAM_B',name:'B',description:'',version:1}}
 ],
 access:accessRows(mode)
});

test('Project Team scope is deterministic and ENFORCED tasks must belong to a scoped Team',()=>{
 const state=scopedState('ENFORCED');
 state.access!.projectTeams.push({id:'pt-a-duplicate',projectId:'project1',teamId:'TEAM_A',version:1,createdAt:NOW});
 assert.deepEqual(projectTeamIds(state,'project1'),['TEAM_A','TEAM_B']);
 assert.doesNotThrow(()=>validateProjectTaskTeam(state,'project1','WS_A'));
 state.access!.projectTeams=state.access!.projectTeams.filter(row=>row.teamId==='TEAM_B');
 assert.throws(()=>validateProjectTaskTeam(state,'project1','WS_A'),/PROJECT_TEAM_SCOPE/);
 const compatibility=scopedState('COMPATIBILITY');
 compatibility.access!.projectTeams=[];
 assert.doesNotThrow(()=>validateProjectTaskTeam(compatibility,'project1','WS_A'));
});

test('Workspace Admin sets Project Teams but cannot exclude the Team of an existing Project Task',()=>{
 const state=scopedState('COMPATIBILITY');
 state.access!.projectTeams=[];
 const first=applyCommand(state,'pm',envelope({type:'SET_PROJECT_TEAMS',projectId:'project1',expectedTeamIds:[],teamIds:['TEAM_A']} as never,'project-team-1'),NOW,TEAMS);
 assert.deepEqual(projectTeamIds(first.state,'project1'),['TEAM_A']);
 assert.equal(first.state.activity.at(-1)?.action,'SET_PROJECT_TEAMS');
 assert.throws(()=>applyCommand(first.state,'pm',envelope({type:'SET_PROJECT_TEAMS',projectId:'project1',expectedTeamIds:['TEAM_A'],teamIds:['TEAM_B']} as never,'project-team-2'),NOW,TEAMS),/PROJECT_TEAM_SCOPE/);
});

test('ENFORCED task create/update rejects a Project Team mismatch while matching work remains allowed',()=>{
 const state=scopedState('ENFORCED');
 state.access!.projectTeams=state.access!.projectTeams.filter(row=>row.teamId==='TEAM_A');
 const created=applyCommand(state,'alice',envelope({type:'CREATE_TASK',fields:{title:'Scoped task',workstream:'WS_A',projectId:'project1',workType:'PROJECT',estimatedHours:1}} as never,'scoped-create'),NOW);
 assert.equal(created.state.tasks.at(-1)?.workstream,'WS_A');
 const candidate=created.state.tasks.at(-1)!;
 assert.throws(()=>applyCommand(created.state,'alice',envelope({type:'UPDATE_TASK',id:candidate.id,version:candidate.version,patch:{workstream:'WS_B'}} as never,'scoped-update'),NOW),/PROJECT_TEAM_SCOPE/);
});
