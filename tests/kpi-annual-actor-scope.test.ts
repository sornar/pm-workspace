import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyAccessState} from '../src/domain/access.ts';
import {DEFAULT_TEAMS,type TeamDefinition} from '../src/domain/model.ts';
import {fixture,member,NOW} from './fixtures.ts';
import {createTrustedAnnualGoal,submitTrustedAnnualActual,reviewTrustedAnnualActual} from '../server/kpi-annual-actor-scope.ts';
import {annualCostSavingScoreInput} from '../src/domain/kpi-annual-goal.ts';

const TEAM='MASTER_ORDER_ALLOCATION',PM='annual_pm',OWNER='annual_owner';
const definition=()=>({kpiId:101,teamId:TEAM,portfolioId:'FIXTURE_PORTFOLIO',weightBps:4000,
 pmId:PM,dataOwnerId:OWNER,year:2026 as const,unit:'THB' as const,title:'Cost Saving' as const,
 target:'20000000' as const,direction:'HIGHER_IS_BETTER' as const,targetEvidence:{reference:'fixture:annual-goal-signoff',contentHash:'b'.repeat(64),recordedBy:PM,recordedAt:'2026-10-14T09:00:00+07:00'}});
const entry={actual:'12000000',evidenceRef:'fixture:cost-ledger',recordedAt:'2026-12-31T17:00:00+07:00'};
function setup(){
 const state=fixture();state.members.push(member(PM),member(OWNER),member('legacy_pm','PM'),member('explicit_admin'));
 state.access=emptyAccessState();
 state.access.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:PM};
 state.access.teamMemberships.push(
  {id:'annual-owner',memberId:OWNER,teamId:TEAM,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
  {id:'annual-pm',memberId:PM,teamId:TEAM,role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
 );
 state.access.workspaceRoles.push({id:'admin',memberId:'explicit_admin',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 return state;
}
const disabled=():TeamDefinition[]=>DEFAULT_TEAMS.map(t=>t.id===TEAM?{...t,active:false}:t);

test('Annual B01–B04 trusted flow checks live Data Owner/PM identity and preserves revisioned published facts',()=>{
 const state=setup(),draft=createTrustedAnnualGoal(state,DEFAULT_TEAMS,definition(),PM);
 const pending=submitTrustedAnnualActual(state,DEFAULT_TEAMS,draft,OWNER,entry,1);
 assert.equal(pending.publishedRevision,null);
 assert.equal(annualCostSavingScoreInput(pending).accepted,false);
 const approved=reviewTrustedAnnualActual(state,DEFAULT_TEAMS,pending,PM,1,true,'2027-01-02T09:00:00+07:00',2);
 assert.equal(approved.publishedRevision,1);
 assert.equal(annualCostSavingScoreInput(approved).aggregate.actual,12000000);
 assert.deepEqual(draft.revisions,[]);
 assert.deepEqual(pending.revisions.map(x=>x.status),['PENDING']);
});

test('Annual B03 does not grant review authority to Team Member PM label, legacy PM or foreign Team PM',()=>{
 const state=setup();
 const downgrade=state.access!.teamMemberships.find(m=>m.memberId===PM)!;downgrade.role='TEAM_MEMBER';
 assert.throws(()=>createTrustedAnnualGoal(state,DEFAULT_TEAMS,definition(),PM),/PM|scope|FORBIDDEN|Team/i);
 const other=setup();other.access!.teamMemberships.find(m=>m.memberId===PM)!.teamId='DEMAND_SUPPLY';
 assert.throws(()=>createTrustedAnnualGoal(other,DEFAULT_TEAMS,definition(),PM),/PM|scope|FORBIDDEN|Team/i);
 const legacy=setup(),d={...definition(),pmId:'legacy_pm'};
 assert.throws(()=>createTrustedAnnualGoal(legacy,DEFAULT_TEAMS,d,'legacy_pm'),/PM|scope|FORBIDDEN|Team/i);
});

test('Annual B03 uses fresh Access on each write and rejects revoked or inactive Data Owner and PM',()=>{
 const state=setup(),draft=createTrustedAnnualGoal(state,DEFAULT_TEAMS,definition(),PM);
 const owner=state.access!.teamMemberships.find(m=>m.memberId===OWNER)!;
 owner.active=false;
 assert.throws(()=>submitTrustedAnnualActual(state,DEFAULT_TEAMS,draft,OWNER,entry,1),/Data Owner|Team|scope|FORBIDDEN/i);
 owner.active=true;
 const pending=submitTrustedAnnualActual(state,DEFAULT_TEAMS,draft,OWNER,entry,1);
 state.access!.teamMemberships.find(m=>m.memberId===PM)!.active=false;
 assert.throws(()=>reviewTrustedAnnualActual(state,DEFAULT_TEAMS,pending,PM,1,true,'2027-01-02T09:00:00+07:00',2),/PM|Team|scope|FORBIDDEN/i);
 state.access!.teamMemberships.find(m=>m.memberId===PM)!.active=true;
 state.members.find(m=>m.id===PM)!.active=false;
 assert.throws(()=>reviewTrustedAnnualActual(state,DEFAULT_TEAMS,pending,PM,1,true,'2027-01-02T09:00:00+07:00',2),/inactive|PM|member/i);
 assert.equal(pending.publishedRevision,null);
});

test('Annual B01–B05 require enforced Access, an active Team definition and both mapped actors',()=>{
 for(const mode of ['MISSING','COMPATIBILITY'] as const){
  const state=setup();
  if(mode==='MISSING')state.access=undefined;else state.access!.cutover!.mode='COMPATIBILITY';
  assert.throws(()=>createTrustedAnnualGoal(state,DEFAULT_TEAMS,definition(),PM),/ENFORCED|Access|scope/i);
 }
 const state=setup();
 assert.throws(()=>createTrustedAnnualGoal(state,disabled(),definition(),PM),/Team|active/i);
 assert.throws(()=>createTrustedAnnualGoal(state,[],definition(),PM),/Team|catalog|mapping/i);
 assert.throws(()=>createTrustedAnnualGoal(state,DEFAULT_TEAMS,{...definition(),dataOwnerId:'nonexistent'},PM),/Data Owner|missing|member/i);
 assert.throws(()=>createTrustedAnnualGoal(state,DEFAULT_TEAMS,{...definition(),teamId:'UNKNOWN'},PM),/Team|catalog|mapping/i);
});

test('Annual PM explicit Workspace Admin may configure/review, but reviewer must still be distinct from Data Owner',()=>{
 const state=setup(),d={...definition(),pmId:'explicit_admin',targetEvidence:{...definition().targetEvidence,recordedBy:'explicit_admin'}};
 const draft=createTrustedAnnualGoal(state,DEFAULT_TEAMS,d,'explicit_admin');
 const pending=submitTrustedAnnualActual(state,DEFAULT_TEAMS,draft,OWNER,entry,1);
 const approved=reviewTrustedAnnualActual(state,DEFAULT_TEAMS,pending,'explicit_admin',1,true,'2027-01-02T09:00:00+07:00',2);
 assert.equal(approved.revisions[0].reviewedBy,'explicit_admin');
 assert.throws(()=>createTrustedAnnualGoal(state,DEFAULT_TEAMS,{...d,dataOwnerId:'explicit_admin'},'explicit_admin'),/independent|distinct/i);
});

test('Annual server-only guard cannot accept an unassigned actor as author, change State or mint approval evidence',()=>{
 const state=setup(),original=structuredClone(state);
 const draft=createTrustedAnnualGoal(state,DEFAULT_TEAMS,definition(),PM);
 assert.throws(()=>submitTrustedAnnualActual(state,DEFAULT_TEAMS,draft,PM,entry,1),/Data Owner|FORBIDDEN/i);
 assert.deepEqual(state,original);
 assert.equal(draft.publishedRevision,null);
 assert.equal('approvalReceipt' in draft,false);
});
