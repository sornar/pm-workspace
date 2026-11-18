import test from 'node:test';
import assert from 'node:assert/strict';
import {httpHarness} from './http-harness.ts';
import {fixture,NOW,task} from './fixtures.ts';
import {bangkokDate} from '../src/domain/selectors.ts';
import type {Command,State} from '../src/domain/model.ts';

const TEAM_A='MASTER_ORDER_ALLOCATION',TEAM_B='DATA_REPORT';
const membership=(id:string,memberId:string,teamId:string)=>({id,memberId,teamId,role:'TEAM_MEMBER' as const,active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL' as const});
function scoped(includeB=false):State {
 const s=fixture();
 s.tasks=[task('visible','alice',{estimatedHours:2}),task('hidden','alice',{estimatedHours:2,workstream:'WS_B'}),task('peer','alice',{estimatedHours:2})];
 s.current=[
  {id:'workstream:MASTER_DATA',kind:'workstream',entityId:'MASTER_DATA',body:{id:'MASTER_DATA',teamId:TEAM_A,name:'A',description:'',version:1}},
  {id:'workstream:WS_B',kind:'workstream',entityId:'WS_B',body:{id:'WS_B',teamId:TEAM_B,name:'B',description:'',version:1}}
 ];
 s.access={workspaceRoles:[{id:'role-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[membership('alice-a','alice',TEAM_A),membership('bob-a','bob',TEAM_A),...(includeB?[membership('alice-b','alice',TEAM_B)]:[])],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 s.fte.supporters.push({taskId:'hidden',memberId:'bob',active:true,version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
 return s;
}
const request=(client:Awaited<ReturnType<typeof httpHarness>>['client'] extends ()=>infer C?C:never,id:string,command:Command)=>
 client.request('/api/commands','POST',{requestId:id,command});

test('HTTP rejects new hidden task writes but retains a committed same-ID replay after access loss',async()=>{
 const h=await httpHarness({state:scoped(true)});
 try{
  const alice=h.client(),admin=h.client();await alice.login('alice');await admin.login('pm');
  const command:Command={type:'UPDATE_TASK',id:'hidden',version:1,patch:{title:'Committed synthetic title'}};
  const committed=await request(alice,'before-scope-loss',command);assert.equal(committed.status,200);
  const revoke=await request(admin,'revoke-synthetic-team',{type:'SET_MEMBER_TEAM_ROLE',memberId:'alice',teamId:TEAM_B,role:'TEAM_MEMBER',active:false,expectedVersion:1});assert.equal(revoke.status,200);
  assert.equal((await alice.request('/api/task-detail?taskId=hidden')).status,404);
  const replay=await request(alice,'before-scope-loss',command);assert.equal(replay.status,200);assert.deepEqual(replay.data,committed.data);
  const denied=await request(alice,'after-scope-loss',{type:'UPDATE_TASK',id:'hidden',version:2,patch:{title:'Should not persist'}});
  assert.equal(denied.status,403);
  const state=await h.repo.read();assert.equal(state.tasks.find(row=>row.id==='hidden')?.title,'Committed synthetic title');
  assert.equal(state.activity.filter(row=>row.requestId==='before-scope-loss').length,1);
  assert.equal(state.activity.some(row=>row.requestId==='after-scope-loss'),false);
 }finally{await h.close();}
});

test('HTTP denies personal Actual for hidden tasks without blocking visible or unallocated work',async()=>{
 const h=await httpHarness({state:scoped()});
 try{
  for(const memberId of ['alice','bob']){
   const client=h.client();await client.login(memberId);
   assert.equal((await client.request('/api/task-detail?taskId=hidden')).status,404);
   const hidden=await request(client,'hidden-actual-'+memberId,{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId,workDate:bangkokDate(new Date()),workType:'BAU',taskId:'hidden',entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:'Synthetic'});
   assert.equal(hidden.status,403);
  }
  const alice=h.client();await alice.login('alice');
  const visible=await request(alice,'visible-actual-control',{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'alice',workDate:bangkokDate(new Date()),workType:'BAU',taskId:'visible',entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:'Synthetic'});
  const unallocated=await request(alice,'unallocated-actual-control',{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'alice',workDate:bangkokDate(new Date()),workType:'ADHOC',taskId:'',entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:'Synthetic'});
  assert.equal(visible.status,200);assert.equal(unallocated.status,200);
  const state=await h.repo.read();assert.equal(state.fte.actualEntries.some(row=>row.taskId==='hidden'),false);
  assert.equal(state.activity.some(row=>row.requestId.startsWith('hidden-actual-')),false);
 }finally{await h.close();}
});

test('HTTP saves visible peer changes without revealing or deleting an unseen relationship',async()=>{
 const initial=scoped();initial.links.push({id:'hidden-link',sourceId:'visible',targetId:'hidden',active:true,createdAt:NOW});
 const h=await httpHarness({state:initial});
 try{
  const alice=h.client();await alice.login('alice');
  const data=await alice.request('/api/data');assert.equal(data.status,200);
  assert.equal(data.data.data.links.some((row:{id:string})=>row.id==='hidden-link'),false);
  const changed=await request(alice,'visible-link-change',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:['peer']});
  assert.equal(changed.status,200);
  const after=await h.repo.read();assert.equal(after.links.find(row=>row.id==='hidden-link')?.active,true);
  assert.ok(after.links.some(row=>row.active&&[row.sourceId,row.targetId].includes('peer')));
  const inaccessible=await request(alice,'inaccessible-link',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:['peer'],taskIds:['peer','hidden']});
  assert.equal(inaccessible.status,409);
  assert.equal((await h.repo.read()).activity.some(row=>row.requestId==='inaccessible-link'),false);
 }finally{await h.close();}
});
