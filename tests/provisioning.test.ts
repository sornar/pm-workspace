import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,member,NOW,envelope} from './fixtures.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {
 emptyProvisioningState,reconcileProvisioningAssignment,evaluateDeprovision,setProvisioningMode,
 type ProvisioningAssignment
} from '../src/domain/provisioning.ts';
import {provisioningRows,provisioningStateFromTables,writeProvisioningState} from '../server/provisioning-store.ts';
import {validateState} from '../src/domain/state-validation.ts';

const assignment=(extra:Partial<ProvisioningAssignment>={}):ProvisioningAssignment=>({externalId:'ext-alice',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',source:'SCIM',...extra});

test('one provisioning mode is authoritative and source reconciliation cannot masquerade as manual ownership',()=>{
 const initial=emptyProvisioningState();
 assert.equal(initial.mode,'MANUAL');
 assert.throws(()=>reconcileProvisioningAssignment(initial,assignment()),/SCIM provisioning is not authoritative/);
 const scim=setProvisioningMode(initial,'SCIM','pm',NOW);
 const next=reconcileProvisioningAssignment(scim,assignment());
 assert.equal(next.assignments.length,1);assert.equal(next.assignments[0].source,'SCIM');
 assert.throws(()=>reconcileProvisioningAssignment(next,assignment({source:'GOOGLE_GROUP'})),/source does not match/);
 assert.throws(()=>reconcileProvisioningAssignment(next,assignment({externalId:'other',source:'SCIM'}),{manualMemberIds:new Set(['alice'])}),/manual break-glass/);
 assert.equal(initial.mode,'MANUAL','input state remains immutable');
});

test('reconciliation is idempotent by external ID and source, and role/team changes update the same assignment',()=>{
 let state=setProvisioningMode(emptyProvisioningState(),'SCIM','pm',NOW);
 state=reconcileProvisioningAssignment(state,assignment());
 const again=reconcileProvisioningAssignment(state,assignment());assert.deepEqual(again,state);
 const changed=reconcileProvisioningAssignment(state,assignment({role:'TEAM_PM'}));
 assert.equal(changed.assignments.length,1);assert.equal(changed.assignments[0].role,'TEAM_PM');
 assert.equal(changed.version,state.version+1);
});

test('deprovision blocks open work and last Workspace Admin without reassigning business records',()=>{
 const state=fixture();state.members.push(member('admin2','PM'));state.projects.push({id:'p1',title:'Owned project',description:'',ownerId:'alice',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW});
 const before=structuredClone(state);
 const blocked=evaluateDeprovision(state,'alice');
 assert.equal(blocked.status,'BLOCKED');
 assert.deepEqual(blocked.blockers.map(row=>row.kind+':'+row.id).sort(),['PROJECT:p1','TASK:task1']);
 assert.deepEqual(state,before,'deprovision evaluation never reassigns or mutates business records');
 state.tasks=state.tasks.filter(row=>row.ownerId!=='alice');state.projects=[];
 assert.equal(evaluateDeprovision(state,'alice').status,'COMPLETED');
 const adminOnly=fixture();adminOnly.members=[member('pm','PM'),member('alice')];
 adminOnly.access={workspaceRoles:[{id:'wr',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[],projectTeams:[]};
 const last=evaluateDeprovision(adminOnly,'pm');assert.equal(last.status,'BLOCKED');assert.deepEqual(last.blockers,[{kind:'OTHER',id:'last-workspace-admin'}]);
});

test('provisioning relational mapping round-trips source ownership and pending deprovision blockers',()=>{
 let state=setProvisioningMode(emptyProvisioningState(),'GOOGLE_GROUP','pm',NOW);
 state=reconcileProvisioningAssignment(state,assignment({source:'GOOGLE_GROUP',externalId:'group-a'}));
 state={...state,deprovisions:[{id:'dep-alice',memberId:'alice',source:'GOOGLE_GROUP',desiredActive:false,status:'BLOCKED',blockers:[{kind:'TASK',id:'task1'}],version:1,createdAt:NOW,updatedAt:NOW}]};
 const tables={pm_provisioning_config:provisioningRows(state,'pm_provisioning_config'),pm_provisioning_assignments:provisioningRows(state,'pm_provisioning_assignments'),pm_deprovision_requests:provisioningRows(state,'pm_deprovision_requests')};
 assert.deepEqual(provisioningStateFromTables(tables),state);
});

test('source reconciliation may revoke current provisioning assignments without deleting durable identities',async()=>{
 let before=setProvisioningMode(emptyProvisioningState(),'SCIM','pm',NOW);before=reconcileProvisioningAssignment(before,assignment({externalId:'map-team-a-user'}));
 const after=structuredClone(before);after.assignments=[];
 const calls:Array<{sql:string;values?:unknown[]}>=[],client={query:async(sql:string,values?:unknown[])=>{calls.push({sql,values});return {rows:[],rowCount:1};}};
 await writeProvisioningState(client,'workspace',before,after);
 assert.equal(calls.filter(call=>call.sql.startsWith('delete from pm_workspace.pm_provisioning_assignments')).length,1);
 const revoke=calls.find(call=>call.sql.startsWith('delete from pm_workspace.pm_provisioning_assignments'))!;assert.equal(revoke.values?.[0],'workspace');assert.deepEqual(JSON.parse(String(revoke.values?.[1])),[{source:'SCIM',externalId:'map-team-a-user'}]);
});

test('Workspace Admin source switch requires stale-safe explicit confirmation and revokes outgoing source access',()=>{
 const state=fixture();state.access={workspaceRoles:[
  {id:'wr-manual',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW},
  {id:'wr_scim_bob',memberId:'bob',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}
 ],teamMemberships:[
  {id:'tm-scim-alice',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'SCIM'},
  {id:'tm-manual-bob',memberId:'bob',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}
 ],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 state.provisioning={...emptyProvisioningState(),mode:'SCIM',version:2,updatedAt:NOW,updatedBy:'pm',scimTokenHashes:['a'.repeat(64)]};
 const command={type:'SET_PROVISIONING_MODE',version:2,expectedMode:'SCIM',mode:'MANUAL',confirmed:true} as any;
 assert.throws(()=>applyCommand(state,'pm',envelope({...command,confirmed:false} as any),NOW),/confirmation/i);
 assert.throws(()=>applyCommand(state,'pm',envelope({...command,expectedMode:'GOOGLE_GROUP'} as any),NOW),/changed/i);
 const next=applyCommand(state,'pm',envelope(command),NOW).state;
 assert.equal(next.provisioning?.mode,'MANUAL');assert.equal(next.provisioning?.version,3);
 assert.equal(next.access?.teamMemberships.find(row=>row.id==='tm-scim-alice')?.active,false);
 assert.equal(next.access?.teamMemberships.find(row=>row.id==='tm-manual-bob')?.active,true);
 assert.equal(next.access?.workspaceRoles.find(row=>row.id==='wr_scim_bob')?.role,'USER');
});

test('provisioning administration configures source mappings and rotates a SCIM bearer without persisting raw secret',()=>{
 const state=fixture();state.access={workspaceRoles:[{id:'wr-manual',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};state.provisioning={...emptyProvisioningState(),version:1,updatedAt:NOW,updatedBy:'pm'};
 const mapping=applyCommand(state,'pm',envelope({type:'UPSERT_PROVISIONING_GROUP_MAPPING',expectedVersion:null,source:'SCIM',externalId:'group-a',displayName:'Group A',role:'TEAM_PM',teamId:'MASTER_ORDER_ALLOCATION'} as any),NOW).state;
 assert.doesNotThrow(()=>validateState(mapping));
 assert.equal(mapping.provisioning?.groupMappings?.[0]?.source,'SCIM');
 assert.equal(mapping.provisioning?.groupMappings?.[0]?.role,'TEAM_PM');
 const raw='scim-secret-value-never-persisted';
 const rotated=applyCommand(mapping,'pm',envelope({type:'ROTATE_SCIM_TOKEN',version:mapping.provisioning!.version,tokenIntentId:'intent-token'} as any),NOW,undefined,{preparedScimTokens:new Map([['intent-token',raw]])} as any).state;
 assert.doesNotThrow(()=>validateState(rotated));
 assert.equal(rotated.provisioning?.scimTokenHashes?.length,1);
 assert.notEqual(rotated.provisioning?.scimTokenHashes?.[0],raw);
 assert.equal(JSON.stringify(rotated).includes(raw),false);
});

test('manual access editor cannot overwrite an active source-owned membership',()=>{
 const state=fixture();state.access={workspaceRoles:[{id:'wr-manual',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[{id:'tm-scim',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'SCIM'}],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};state.provisioning={...emptyProvisioningState(),mode:'SCIM',version:1,updatedAt:NOW,updatedBy:'pm'};
 assert.throws(()=>applyCommand(state,'pm',envelope({type:'SET_MEMBER_TEAM_ROLE',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',expectedVersion:1,role:'TEAM_PM',active:true}),NOW),/source-managed/i);
});
