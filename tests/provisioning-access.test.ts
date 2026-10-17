import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileProvisionedAccess} from '../server/provisioning-access.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {emptyProvisioningState,type ProvisioningAssignment,type ProvisioningSource} from '../src/domain/provisioning.ts';
import {fixture,NOW} from './fixtures.ts';

const assignment=(source:ProvisioningSource,externalId:string,memberId:string,role:'WORKSPACE_ADMIN'|'TEAM_PM'|'TEAM_MEMBER',teamId:string|null):ProvisioningAssignment=>({source,externalId,memberId,role,teamId});
const stateFor=(source:ProvisioningSource,assignments:ProvisioningAssignment[])=>{const state=fixture();state.access=emptyAccessState();state.provisioning={...emptyProvisioningState(),mode:source,assignments};return state;};

test('team reconciliation preserves stable IDs, role precedence, idempotency and source revocation',()=>{
 const state=stateFor('SCIM',[
  assignment('SCIM','member','alice','TEAM_MEMBER','MASTER_ORDER_ALLOCATION'),
  assignment('SCIM','pm','alice','TEAM_PM','MASTER_ORDER_ALLOCATION')
 ]);
 reconcileProvisionedAccess(state,'SCIM',NOW);
 const row=state.access!.teamMemberships[0];
 assert.equal(row.id,'tm_scim_0652680f2df9e1d19f9c');assert.equal(row.role,'TEAM_PM');assert.equal(row.active,true);assert.equal(row.version,1);
 const snapshot=structuredClone(state.access);reconcileProvisionedAccess(state,'SCIM','2026-09-20T00:00:00.000Z');assert.deepEqual(state.access,snapshot);
 state.provisioning!.assignments=[];reconcileProvisionedAccess(state,'SCIM','2026-09-20T01:00:00.000Z');assert.equal(row.active,false);assert.equal(row.version,2);
 state.provisioning!.assignments=[assignment('SCIM','member','alice','TEAM_MEMBER','MASTER_ORDER_ALLOCATION')];reconcileProvisionedAccess(state,'SCIM','2026-09-20T02:00:00.000Z');assert.equal(row.active,true);assert.equal(row.role,'TEAM_MEMBER');assert.equal(row.version,3);
});

test('inactive members lose source access while manual and other-source team ownership are preserved',()=>{
 const state=stateFor('SCIM',[assignment('SCIM','member','alice','TEAM_PM','MASTER_ORDER_ALLOCATION')]);
 state.access!.teamMemberships=[
  {id:'manual',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
  {id:'google',memberId:'bob',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'GOOGLE_GROUP'}
 ];
 reconcileProvisionedAccess(state,'SCIM',NOW);
 assert.equal(state.access!.teamMemberships.length,2);assert.equal(state.access!.teamMemberships.find(row=>row.id==='manual')?.role,'TEAM_MEMBER');assert.equal(state.access!.teamMemberships.find(row=>row.id==='google')?.active,true);
 state.access!.teamMemberships.push({id:'tm_scim_alice_extra',memberId:'alice',teamId:'DATA_REPORT',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'SCIM'});
 state.members.find(row=>row.id==='alice')!.active=false;reconcileProvisionedAccess(state,'SCIM','2026-09-20T03:00:00.000Z');assert.equal(state.access!.teamMemberships.find(row=>row.id==='tm_scim_alice_extra')?.active,false);
});

test('workspace admin reconciliation keeps manual break-glass ownership and exact source IDs',()=>{
 const state=stateFor('SCIM',[assignment('SCIM','admin','bob','WORKSPACE_ADMIN',null)]);
 state.access!.workspaceRoles=[{id:'wr-manual-break-glass',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}];
 reconcileProvisionedAccess(state,'SCIM',NOW);
 const sourceAdmin=state.access!.workspaceRoles.find(row=>row.memberId==='bob')!;assert.equal(sourceAdmin.id,'wr_scim_81b637d8fcd2c6da6359');assert.equal(sourceAdmin.role,'WORKSPACE_ADMIN');
 state.provisioning!.assignments=[];reconcileProvisionedAccess(state,'SCIM','2026-09-20T04:00:00.000Z');assert.equal(sourceAdmin.role,'USER');assert.equal(state.access!.workspaceRoles.find(row=>row.id==='wr-manual-break-glass')?.role,'WORKSPACE_ADMIN');
});

test('google source uses its own stable IDs and cannot take over an existing manual workspace role',()=>{
 const created=stateFor('GOOGLE_GROUP',[
  assignment('GOOGLE_GROUP','team','alice','TEAM_MEMBER','MASTER_ORDER_ALLOCATION'),
  assignment('GOOGLE_GROUP','admin','bob','WORKSPACE_ADMIN',null)
 ]);
 reconcileProvisionedAccess(created,'GOOGLE_GROUP',NOW);
 assert.equal(created.access!.teamMemberships[0]?.id,'tm_google_group_0652680f2df9e1d19f9c');assert.equal(created.access!.workspaceRoles[0]?.id,'wr_google_group_81b637d8fcd2c6da6359');
 const preserved=stateFor('GOOGLE_GROUP',[assignment('GOOGLE_GROUP','admin','bob','WORKSPACE_ADMIN',null)]);
 preserved.access!.workspaceRoles=[{id:'wr-manual-bob',memberId:'bob',role:'USER',version:1,createdAt:NOW,updatedAt:NOW}];
 reconcileProvisionedAccess(preserved,'GOOGLE_GROUP',NOW);
 assert.equal(preserved.access!.workspaceRoles.length,1);assert.equal(preserved.access!.workspaceRoles[0].role,'USER');
});
