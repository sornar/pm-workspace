import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTrustedBauAutoCatalog,resolveBauPilotIdentity} from '../server/bau-auto-catalog.ts';
import {previewApprovedBauAutoCreate} from '../src/domain/bau-auto-approval.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {DEFAULT_TEAMS,type State,type TeamDefinition} from '../src/domain/model.ts';
import {fixture,member,NOW} from './fixtures.ts';
import type {CalendarData} from '../src/domain/work-calendar.ts';

const TEAM='MASTER_ORDER_ALLOCATION',PM='reviewer',OWNER='bayram';
const calendar:CalendarData={version:0,effectiveFrom:'',exceptions:[]};
function setup(){
 const state=fixture();
 state.members.push(member(PM),member(OWNER),member('admin'),member('legacy-pm','PM'));
 state.access=emptyAccessState();
 state.access.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'admin'};
 state.access.teamMemberships.push(
  {id:'owner-team',memberId:OWNER,teamId:TEAM,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
  {id:'pm-team',memberId:PM,teamId:TEAM,role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
 );
 state.access.workspaceRoles.push({id:'admin-role',memberId:'admin',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 const config={id:'master-data-weekly',version:5,status:'ACTIVE' as const,calendarVersion:0,
  teamId:TEAM,workstreamId:'MASTER_DATA',ownerMemberId:OWNER,
  approval:{scheduleId:'master-data-weekly',configVersion:5,pmMemberId:PM,receiptId:'fixture-approval',
   approvedAt:'2026-10-05T08:00:00+07:00'}};
 return {state,config};
}
const dryRun=(state:State,config:ReturnType<typeof setup>['config'],teams:readonly TeamDefinition[]=DEFAULT_TEAMS)=>
 previewApprovedBauAutoCreate(config,buildTrustedBauAutoCatalog(state,teams),calendar,'2026-10-12','2026-10-12T09:00:00+07:00',[]);

test('B09 server-only catalog derives active Teams, Workstreams, Member roles and Admin identities from verified State',()=>{
 const {state,config}=setup();
 const catalog=buildTrustedBauAutoCatalog(state,DEFAULT_TEAMS);
 assert.ok(catalog.activeMemberIds.includes(OWNER));
 assert.ok(catalog.activeTeamIds.includes(TEAM));
 assert.deepEqual(catalog.activeWorkstreams.find(row=>row.id==='MASTER_DATA'),{id:'MASTER_DATA',teamId:TEAM});
 assert.ok(catalog.authorizedPmIds.includes(PM));
 assert.ok(catalog.authorizedPmIds.includes('admin'));
 assert.ok(catalog.workspaceAdminMemberIds.includes('admin'));
 assert.deepEqual(catalog.activeTeamMemberships.find(row=>row.memberId===OWNER),{memberId:OWNER,teamId:TEAM,role:'TEAM_MEMBER',active:true});
 assert.equal(catalog.workspaceAdminMemberIds.includes('legacy-pm'),false);
 assert.equal(JSON.stringify(catalog).includes('googleSub'),false);
 assert.equal(dryRun(state,config).status,'PREVIEW_ELIGIBLE');
});

test('B09 trusted catalog immediately blocks revoked Team PM, revoked owner, inactive Members and disabled Teams',()=>{
 const each=[
  (s:State)=>{s.access!.teamMemberships.find(row=>row.memberId===PM)!.active=false;},
  (s:State)=>{s.access!.teamMemberships.find(row=>row.memberId===OWNER)!.active=false;},
  (s:State)=>{s.members.find(row=>row.id===OWNER)!.active=false;},
  (s:State)=>{s.members.find(row=>row.id===PM)!.active=false;},
 ];
 for(const change of each){const {state,config}=setup();change(state);assert.equal(dryRun(state,config).status,'BLOCKED');}
 const {state,config}=setup();
 assert.equal(dryRun(state,config,DEFAULT_TEAMS.map(team=>team.id===TEAM?{...team,active:false}:team)).status,'BLOCKED');
});

test('B09 trusted catalog never upgrades foreign-Team PM, Team Member approver or legacy PM into approval authority',()=>{
 for(const role of ['TEAM_MEMBER','TEAM_PM'] as const){
  const {state,config}=setup();
  const row=state.access!.teamMemberships.find(row=>row.memberId===PM)!;
  row.role=role;row.teamId=role==='TEAM_PM'?'DEMAND_SUPPLY':TEAM;
  assert.equal(dryRun(state,config).status,'BLOCKED');
 }
 const {state,config}=setup();config.approval.pmMemberId='legacy-pm';
 assert.equal(dryRun(state,config).status,'BLOCKED');
});

test('B09 current explicit Workspace Admin can approve without a Team membership, but deactivation immediately revokes it',()=>{
 const {state,config}=setup();config.approval.pmMemberId='admin';
 assert.equal(dryRun(state,config).status,'PREVIEW_ELIGIBLE');
 state.members.find(row=>row.id==='admin')!.active=false;
 assert.equal(dryRun(state,config).status,'BLOCKED');
});

test('B09 mapper fails closed for absent/non-enforced Access, absent Team catalog and missing Workstream',()=>{
 for(const mode of ['MISSING','COMPATIBILITY'] as const){
  const {state,config}=setup();
  if(mode==='MISSING')state.access=undefined;
  else state.access!.cutover!.mode='COMPATIBILITY';
  assert.equal(dryRun(state,config).status,'BLOCKED');
 }
 const {state,config}=setup();
 assert.equal(dryRun(state,config,[]).status,'BLOCKED');
 config.workstreamId='NOT_A_WORKSTREAM';
 assert.equal(dryRun(state,config).status,'BLOCKED');
});

test('B09 catalog is a deterministic read-only projection and does not mutate State or record Config approvals',()=>{
 const {state,config}=setup();
 const original=structuredClone(state);
 const first=buildTrustedBauAutoCatalog(state,DEFAULT_TEAMS);
 const second=buildTrustedBauAutoCatalog(state,DEFAULT_TEAMS);
 assert.deepEqual(first,second);
 assert.deepEqual(state,original);
 assert.equal(dryRun(state,config).status,'PREVIEW_ELIGIBLE');
 assert.equal('approval' in first,false);
 assert.equal('receiptId' in first,false);
});

test('Q06 resolves BAYRAM from a unique active first-name token and the verified Master Data Team',()=>{
 const {state}=setup();
 state.members.find(row=>row.id===OWNER)!.name='BAYRAM WAEHAMA';
 const resolved=resolveBauPilotIdentity(state,DEFAULT_TEAMS);
 assert.deepEqual(resolved,{status:'RESOLVED',memberId:OWNER,teamId:TEAM,workstreamId:'MASTER_DATA'});
 const other=member('bayram-duplicate');other.name='Bayram Another';state.members.push(other);
 assert.equal(resolveBauPilotIdentity(state,DEFAULT_TEAMS).status,'BLOCKED','never choose between duplicate active people');
 other.active=false;
 assert.deepEqual(resolveBauPilotIdentity(state,DEFAULT_TEAMS),resolved,'inactive names do not cause ambiguity');
});

test('Q06 fails closed if BAYRAM owner, Team, membership, Access cutover or Workstream is not current',()=>{
 const changes=[
  (s:State)=>{s.members.find(row=>row.id===OWNER)!.active=false;},
  (s:State)=>{s.access!.teamMemberships.find(row=>row.memberId===OWNER)!.active=false;},
  (s:State)=>{s.access!.teamMemberships.find(row=>row.memberId===OWNER)!.teamId='DEMAND_SUPPLY';},
  (s:State)=>{s.access!.cutover!.mode='COMPATIBILITY';},
  (s:State)=>{s.current=[{id:'disabled',kind:'workstream',entityId:'MASTER_DATA',body:{id:'MASTER_DATA',teamId:TEAM,name:'Master Data',description:'',version:1,active:false}}];},
 ];
 for(const change of changes){const {state}=setup();state.members.find(row=>row.id===OWNER)!.name='BAYRAM WAEHAMA';change(state);
  assert.equal(resolveBauPilotIdentity(state,DEFAULT_TEAMS).status,'BLOCKED');
 }
 const {state}=setup();state.members.find(row=>row.id===OWNER)!.name='BAYRAM WAEHAMA';
 assert.equal(resolveBauPilotIdentity(state,DEFAULT_TEAMS.map(team=>team.id===TEAM?{...team,active:false}:team)).status,'BLOCKED');
 assert.equal(resolveBauPilotIdentity(state,[]).status,'BLOCKED');
});
