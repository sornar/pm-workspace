import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutomationRuntime} from '../server/automation-runtime.ts';
import {MemoryStore,Repository} from '../server/store.ts';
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
