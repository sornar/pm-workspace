import test from 'node:test';
import assert from 'node:assert/strict';
import {commandHash} from '../src/domain/engine.ts';
import {parsePlanningCommand} from '../src/domain/planning-validation.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {fixture,NOW,task} from './fixtures.ts';
import {httpHarness} from './http-harness.ts';

const command={type:'CREATE_PROJECT_PLAN',projectId:'synthetic-project',title:'Synthetic title',startDate:'2099-01-01',ownerId:'alice'} as const;
const pending={requestId:'synthetic-replan-request',command};
function seed(){
 const state=fixture();
 state.projects.push({id:'synthetic-project',title:'Current',description:'',ownerId:'alice',startDate:'',dueDate:'',archived:false,version:2,createdAt:NOW,updatedAt:NOW});
 state.tasks=[task('synthetic-task','alice',{projectId:'synthetic-project',workType:'PROJECT'})];
 return state;
}
class SyntheticReceiptStore extends MemoryStore{
 async receipt(actor:string,request:string){
  return actor==='pm'&&request===pending.requestId?{requestHash:commandHash(parsePlanningCommand(command)!),result:{id:'synthetic-plan',version:1}}:null;
 }
}

test('normal HTTP rejects new Project replans without writing',async()=>{
 const h=await httpHarness({state:seed()});
 try{
  const client=h.client();await client.login('pm');const before=await h.repo.read();
  const response=await client.request('/api/commands','POST',{...pending,command:{...command,reviewedProjectVersion:2}});
  assert.equal(response.status,503);assert.equal(response.data.error.code,'REPLAN_ADMISSION_UNAVAILABLE');
  assert.deepEqual(await h.repo.read(),before);
 }finally{await h.close();}
});

test('read-only receipt lookup binds actor, workspace, request and normalized command',async()=>{
 const h=await httpHarness({repository:new Repository(new SyntheticReceiptStore(seed()))});
 try{
  const client=h.client();await client.login('pm');const before=await h.repo.read();
  const response=await client.request('/api/replan/receipt','POST',pending);
  assert.equal(response.status,200);
  assert.deepEqual(response.data,{status:'completed',workspaceId:'test-workspace',actorId:'pm',requestId:pending.requestId,commandHash:commandHash(parsePlanningCommand(command)!),result:{id:'synthetic-plan',version:1}});
  assert.deepEqual(await h.repo.read(),before);
  const changed=await client.request('/api/replan/receipt','POST',{...pending,command:{...command,title:'Different'}});
  assert.equal(changed.status,409);assert.equal(changed.data.error.code,'IDEMPOTENCY_CONFLICT');
  const missing=await client.request('/api/replan/receipt','POST',{...pending,requestId:'absent-request'});
  assert.equal(missing.status,200);assert.equal(missing.data.status,'pending');
 }finally{await h.close();}
});

test('an old committed request replays before the new admission guard',async()=>{
 const h=await httpHarness({repository:new Repository(new SyntheticReceiptStore(seed()))});
 try{
  const client=h.client();await client.login('pm');const before=await h.repo.read();
  const replay=await client.request('/api/commands','POST',pending);
  assert.equal(replay.status,200);assert.deepEqual(replay.data,{result:{id:'synthetic-plan',version:1}});
  const altered=await client.request('/api/commands','POST',{...pending,command:{...command,reviewedProjectVersion:2}});
  assert.equal(altered.status,409);assert.equal(altered.data.error.code,'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(await h.repo.read(),before);
 }finally{await h.close();}
});

test('an authorized owner can verify an existing receipt after the Project is archived',async()=>{
 const state=seed();state.projects[0].archived=true;
 const h=await httpHarness({repository:new Repository(new SyntheticReceiptStore(state))});
 try{
  const client=h.client();await client.login('pm');
  const response=await client.request('/api/replan/receipt','POST',pending);
  assert.equal(response.status,200);assert.equal(response.data.status,'completed');assert.equal(response.data.result.id,'synthetic-plan');
 }finally{await h.close();}
});

test('a caller outside the Project scope cannot obtain its receipt or source details',async()=>{
 const state=seed();
 state.projects[0].archived=true;
 state.access={
  workspaceRoles:[{id:'synthetic-admin',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
  teamMemberships:[],
  projectTeams:[{id:'synthetic-project-team',projectId:'synthetic-project',teamId:'MASTER_ORDER_ALLOCATION',version:1,createdAt:NOW}],
  cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}
 };
 const h=await httpHarness({repository:new Repository(new SyntheticReceiptStore(state))});
 try{
  const client=h.client();await client.login('alice');
  const response=await client.request('/api/replan/receipt','POST',pending);
  assert.equal(response.status,403);
  assert.doesNotMatch(JSON.stringify(response.data),/Current|synthetic-plan|commandHash/);
 }finally{await h.close();}
});

test('an invalid stored result cannot become a completed receipt',async()=>{
 class CorruptReceiptStore extends MemoryStore{
  async receipt(){return {requestHash:commandHash(parsePlanningCommand(command)!),result:{id:'',version:0}};}
 }
 const h=await httpHarness({repository:new Repository(new CorruptReceiptStore(seed()))});
 try{
  const client=h.client();await client.login('pm');
  const response=await client.request('/api/replan/receipt','POST',pending);
  assert.equal(response.status,503);assert.equal(response.data.error.code,'RECEIPT_CORRUPT');
 }finally{await h.close();}
});

test('a legacy activity without proven durable authority remains pending',async()=>{
 const state=seed(),result={id:'legacy-plan',version:1};
 state.activity.push({id:'legacy-event',actorId:'pm',action:command.type,entityId:result.id,detail:'Synthetic history',createdAt:NOW,requestId:pending.requestId,requestHash:commandHash(parsePlanningCommand(command)!),result,changes:{}});
 const h=await httpHarness({state});
 try{
  const client=h.client();await client.login('pm');
  const response=await client.request('/api/replan/receipt','POST',pending);
  assert.equal(response.status,200);assert.deepEqual(response.data,{status:'pending'});
 }finally{await h.close();}
});
