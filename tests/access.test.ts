import test from 'node:test';
import assert from 'node:assert/strict';
import {actorScope,can,canReadMember,emptyAccessState,type AccessState,type TeamMembership} from '../src/domain/access.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {fixture,member,NOW} from './fixtures.ts';

const membership=(id:string,memberId:string,teamId:string,role:'TEAM_PM'|'TEAM_MEMBER',patch:Partial<TeamMembership>={}):TeamMembership=>({
 id,memberId,teamId,role,active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL',...patch
});

const access=(memberships:TeamMembership[]=[]):AccessState=>({workspaceRoles:[],teamMemberships:memberships,projectTeams:[]});

test('legacy PM maps to Workspace Admin compatibility with every capability',()=>{
 const scope=actorScope(access(),member('pm','PM'));
 assert.equal(scope.workspaceRole,'WORKSPACE_ADMIN');
 for(const capability of ['workspace.admin','team.manage','member.manage','project.manage','task.manage','task.review','fte.review','governance.decide','planning.manage','automation.manage','portfolio.read'] as const){
  assert.equal(can(scope,capability,'TEAM_A'),true,capability);
 }
});

test('member Team roles build deterministic multi-Team scope and exclude inactive membership',()=>{
 const scope=actorScope(access([
  membership('m-a','alice','TEAM_A','TEAM_PM'),
  membership('m-b','alice','TEAM_B','TEAM_MEMBER'),
  membership('m-c','alice','TEAM_C','TEAM_PM',{active:false}),
  membership('m-other','bob','TEAM_D','TEAM_PM')
 ]),member('alice'));
 assert.equal(scope.workspaceRole,'USER');
 assert.deepEqual([...scope.visibleTeamIds],['TEAM_A','TEAM_B']);
 assert.deepEqual([...scope.teamRoles.entries()],[['TEAM_A','TEAM_PM'],['TEAM_B','TEAM_MEMBER']]);
 assert.equal(can(scope,'task.review','TEAM_A'),true);
 assert.equal(can(scope,'automation.manage','TEAM_A'),true);
 assert.equal(can(scope,'task.review','TEAM_B'),false);
 assert.equal(can(scope,'portfolio.read','TEAM_B'),true);
 assert.equal(can(scope,'portfolio.read','TEAM_C'),false);
 assert.equal(can(scope,'task.review','TEAM_D'),false);
});

test('explicit workspace role can grant Workspace Admin during migration without changing legacy member role',()=>{
 const data=access();data.workspaceRoles.push({id:'wr-alice',memberId:'alice',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 const scope=actorScope(data,member('alice'));
 assert.equal(scope.workspaceRole,'WORKSPACE_ADMIN');
 assert.equal(can(scope,'workspace.admin'),true);
 assert.equal(can(scope,'governance.decide','ANY_TEAM'),true);
});

test('enforced Team users cannot read an explicit Workspace Admin through shared Team membership',()=>{
 const data=access([membership('m-alice','alice','TEAM_A','TEAM_MEMBER'),membership('m-admin','admin','TEAM_A','TEAM_PM')]);
 data.workspaceRoles.push({id:'wr-admin',memberId:'admin',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 data.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'admin'};
 const aliceScope=actorScope(data,member('alice')),adminScope=actorScope(data,member('admin'));
 assert.equal(canReadMember({access:data},aliceScope,'admin'),false);
 assert.equal(canReadMember({access:data},adminScope,'alice'),true);
});

test('access state validation rejects duplicate active Team membership and malformed persisted roles',()=>{
 const state=fixture();state.access=access([
  membership('m-a','alice','TEAM_A','TEAM_MEMBER'),
  membership('m-b','alice','TEAM_A','TEAM_PM')
 ]);
 assert.throws(()=>validateState(state),/STATE_DATA/);
 const bad=fixture();bad.access=access([membership('m-a','alice','TEAM_A','TEAM_MEMBER',{role:'OWNER' as never})]);
 assert.throws(()=>validateState(bad),/STATE_DATA/);
});

test('empty access state is valid and does not mutate caller-owned membership data',()=>{
 const state=fixture();state.access=emptyAccessState();assert.doesNotThrow(()=>validateState(state));
 const rows=[membership('m-a','alice','TEAM_A','TEAM_PM')];const before=structuredClone(rows);
 actorScope(access(rows),member('alice'));
 assert.deepEqual(rows,before);
});
