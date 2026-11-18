import test from 'node:test';
import assert from 'node:assert/strict';
import {httpHarness} from './http-harness.ts';
import {fixture,NOW} from './fixtures.ts';

function state(mode:'COMPATIBILITY'|'ENFORCED',role:'USER'|'WORKSPACE_ADMIN',legacy:'MEMBER'|'PM'='MEMBER'){
 const value=fixture(),alice=value.members.find(member=>member.id==='alice')!;alice.role=legacy;
 value.access={workspaceRoles:[
  {id:'wr_pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW},
  {id:'wr_alice',memberId:'alice',role,version:1,createdAt:NOW,updatedAt:NOW}
 ],teamMemberships:[{id:'tm_alice',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}],
 projectTeams:[],cutover:{mode,version:1,updatedAt:NOW,updatedBy:'pm'}};
 return value;
}

for(const row of [
 {name:'compatibility member',mode:'COMPATIBILITY',role:'USER',legacy:'MEMBER',mutate:true,recovery:true,manage:false},
 {name:'enforced team PM',mode:'ENFORCED',role:'USER',legacy:'MEMBER',mutate:false,recovery:false,manage:false},
 {name:'enforced legacy PM without Workspace Admin',mode:'ENFORCED',role:'USER',legacy:'PM',mutate:false,recovery:false,manage:false},
 {name:'enforced Workspace Admin with MEMBER label',mode:'ENFORCED',role:'WORKSPACE_ADMIN',legacy:'MEMBER',mutate:true,recovery:true,manage:true},
] as const){
 test(`KPI session capabilities reflect ${row.name}`,async()=>{
  const h=await httpHarness({state:state(row.mode,row.role,row.legacy)});
  try{const client=h.client();await client.login('alice');const session=await client.request('/api/kpi/session');
   assert.equal(session.status,200);assert.deepEqual(session.data.kpiCapabilities,{version:1,canMutate:row.mutate,canReadRecovery:row.recovery,canManageRecovery:row.manage});
  }finally{await h.close();}
 });
}

test('a fresh KPI session reflects demotion; server still rejects writes',async()=>{
 const h=await httpHarness({state:state('ENFORCED','WORKSPACE_ADMIN')});
 try{const client=h.client();await client.login('alice');const before=await client.request('/api/kpi/session');assert.equal(before.data.kpiCapabilities.canMutate,true);
  await h.repo.transact(current=>{const next=structuredClone(current),role=next.access!.workspaceRoles.find(item=>item.memberId==='alice')!;role.role='USER';role.version++;return {state:next,result:null};});
  const after=await client.request('/api/kpi/session');assert.equal(after.data.kpiCapabilities.canMutate,false);
  const denied=await client.request('/api/kpi/commands','POST',{requestId:'capability-denied-0001',command:{type:'delete',ids:[1],expected:{1:null}}});assert.equal(denied.status,403);
 }finally{await h.close();}
});

test('KPI session read-scope stamp changes when a visible Team is revoked',async()=>{
 const h=await httpHarness({state:state('ENFORCED','USER')});
 try{
  const client=h.client();await client.login('alice');const before=await client.request('/api/kpi/session');
  await h.repo.transact(current=>{const next=structuredClone(current);next.access!.teamMemberships=[];return {state:next,result:null};});
  const after=await client.request('/api/kpi/session');
  assert.deepEqual(before.data.kpiCapabilities,after.data.kpiCapabilities);
  assert.match(before.data.kpiScopeStamp,/^[a-f0-9]{64}$/);
  assert.match(after.data.kpiScopeStamp,/^[a-f0-9]{64}$/);
  assert.notEqual(before.data.kpiScopeStamp,after.data.kpiScopeStamp);
 }finally{await h.close();}
});
