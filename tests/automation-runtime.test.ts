import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutomationRuntime} from '../server/automation-runtime.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {holdCutover,type CutoverAdmission,type KpiWriteIntent} from '../server/write-cutover.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {fixture,task} from './fixtures.ts';

const NOW='2026-09-19T03:00:00.000Z';

function automatedState(){
 const state=fixture();state.tasks=[task('due','alice',{dueDate:'2026-09-19'})];state.automation=emptyAutomationState();
 state.automation.endpoints.push({id:'endpoint_one',name:'Ops',url:'https://hooks.example.com/pm',encryptedSecret:'v1.ciphertext',active:true,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null});
 state.automation.rules.push({id:'rule_one',teamId:null,name:'Due today',enabled:true,condition:{type:'TASK_DUE_IN',days:0},effects:[{type:'IN_APP',audience:'OWNER'},{type:'WEBHOOK',endpointId:'endpoint_one'}],version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null});
 return state;
}

test('concurrent duplicate ticks create one occurrence, one notification and one outbox delivery identity',async()=>{
 const initial=automatedState(),repo=new Repository(new MemoryStore(initial)),runtime=createAutomationRuntime(repo,'workspace-test');
 const [first,second]=await Promise.all([runtime.tick(NOW),runtime.tick(NOW)]);
 const state=await repo.read(),automation=state.automation!;
 assert.equal(automation.occurrences.length,1);assert.equal(automation.notifications.length,1);assert.equal(automation.outbox.length,1);assert.equal(automation.runs.length,2);
 assert.equal(automation.occurrences[0].notificationIds[0],automation.notifications[0].id);
 assert.equal(automation.occurrences[0].outboxIds[0],automation.outbox[0].id);
 assert.equal(automation.outbox[0].effectIndex,1);
 assert.equal(automation.notifications[0].recipientId,'alice');
 assert.equal(first.occurrencesCreated+second.occurrencesCreated,1);
 assert.equal(first.notificationsCreated+second.notificationsCreated,1);
 assert.equal(first.outboxCreated+second.outboxCreated,1);
 assert.deepEqual(state.tasks,initial.tasks);assert.deepEqual(state.projects,initial.projects);assert.deepEqual(state.fte,initial.fte);
});

test('later ticks update the open occurrence and resolve it without repeating effects',async()=>{
 const repo=new Repository(new MemoryStore(automatedState())),runtime=createAutomationRuntime(repo,'workspace-test');
 await runtime.tick(NOW);
 await runtime.tick('2026-09-19T04:00:00.000Z');
 let state=await repo.read();assert.equal(state.automation!.occurrences[0].lastMatchedAt,'2026-09-19T04:00:00.000Z');assert.equal(state.automation!.notifications.length,1);assert.equal(state.automation!.outbox.length,1);
 await repo.transact(current=>{const next=structuredClone(current);next.tasks[0].status='DONE';return {state:next,result:null};});
 const result=await runtime.tick('2026-09-19T05:00:00.000Z');state=await repo.read();
 assert.equal(state.automation!.occurrences[0].resolvedAt,'2026-09-19T05:00:00.000Z');assert.equal(result.resolved,1);assert.equal(state.automation!.notifications.length,1);assert.equal(state.automation!.outbox.length,1);
});

test('scheduler tick commits deterministic effects before invoking durable webhook delivery',async()=>{
 const repo=new Repository(new MemoryStore(automatedState()));let deliveredAt='',outboxCount=0;
 const runtime=createAutomationRuntime(repo,'workspace-test',{deliverDue:async now=>{deliveredAt=now??'';outboxCount=(await repo.read()).automation!.outbox.length;return {claimed:1,delivered:1,retried:0,dead:0};}});
 const run=await runtime.tick(NOW);assert.equal(run.outboxCreated,1);assert.equal(deliveredAt,NOW);assert.equal(outboxCount,1);
});

test('Guarded scheduler reserves and commits the parent before a held delivery',async()=>{
 const requestId='c74a1640-ed49-430d-aba3-a2518fcc327b';
 const context={secret:'synthetic-automation-admission-secret',requestId};
 const phases:string[]=[],intents:KpiWriteIntent[]=[];
 let decision:CutoverAdmission='held';
 class GuardedStore extends MemoryStore {
  readonly cutover={
   reserve:async(intent:KpiWriteIntent)=>{phases.push('reserve');intents.push(intent);return decision;},
   missingOutcomeHeld:async()=>true,
  };
  async withWriter<T>(work:()=>Promise<T>,intent?:KpiWriteIntent){
   assert.equal(intent,intents.at(-1));phases.push('write');
   const result=await work();phases.push('committed');return result;
  }
 }
 const repo=new Repository(new GuardedStore(automatedState()));
 const runtime=createAutomationRuntime(repo,'workspace-test',{deliverDue:async(now,parent)=>{
  assert.equal(now,NOW);assert.equal(parent,intents.at(-1));
  const {automation}=await repo.read();
  assert.equal(automation?.runs[0].id,`run_${requestId}`);
  assert.equal(automation?.outbox.length,1);
  phases.push('child-held');holdCutover();
 }});
 await assert.rejects(()=>runtime.tick(NOW),{code:'WRITE_CUTOVER_HELD',status:503});
 assert.deepEqual(phases,[]);
 await assert.rejects(()=>runtime.tick(NOW,context),{code:'WRITE_CUTOVER_HELD',status:503});
 assert.deepEqual(phases,['reserve']);
 assert.deepEqual((await repo.read()).automation?.runs,[]);
 phases.length=0;decision='reserved';
 const run=await runtime.tick(NOW,context);
 const intent=intents.at(-1)!;
 assert.equal(intent.lane,'automation');assert.equal(intent.requestId,`${requestId}.tick`);
 assert.match(intent.digest,/^[0-9a-f]{64}$/);
 assert.deepEqual(phases,['reserve','write','committed','child-held']);
 assert.equal(run.id,`run_${requestId}`);
 assert.equal(run.status,'COMPLETED');
});

test('Compatibility tick still propagates delivery errors after the parent commit',async()=>{
 const repo=new Repository(new MemoryStore(automatedState()));
 const runtime=createAutomationRuntime(repo,'workspace-test',{deliverDue:async(_now,parent)=>{
  assert.equal(parent,undefined);holdCutover();
 }});
 await assert.rejects(()=>runtime.tick(NOW,{secret:'ignored-in-compatibility',requestId:'not-a-run-id'}),{code:'WRITE_CUTOVER_HELD',status:503});
 const {automation}=await repo.read();
 assert.match(automation!.runs[0].id,/^run_[0-9a-f-]{36}$/);
 assert.equal(automation!.runs[0].status,'COMPLETED');
});
