import test from 'node:test';
import assert from 'node:assert/strict';
import {ControlledStore, stateFingerprint, type ControlSession, type PendingWrite, type WriterControl} from '../server/control-store.ts';
import type {State} from '../src/domain/model.ts';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {taskScheduleDocument,taskScheduleView} from '../src/domain/task-schedule.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {decodeState,encodeState,SCHEMAS,SheetsStore} from '../server/sheets.ts';
import {envelope,fixture, NOW} from './fixtures.ts';

class SyntheticControl implements WriterControl {
 current: PendingWrite | null = null;
 completed: PendingWrite[] = [];
 locked = false;
 async exclusive<T>(work: (session: ControlSession) => Promise<T>): Promise<T> {
  if (this.locked) throw Error('WRITER_BUSY');
  this.locked = true;
  try {
   return await work({
    pending: async () => this.current,
    prepare: async write => {
     assert.equal(this.current, null);
     this.current = structuredClone(write);
    },
    complete: async write => {
     assert.equal(this.current?.id, write.id);
     this.completed.push(structuredClone(write));
     this.current = null;
    },
    reject: async id => {
     assert.equal(this.current?.id, id);
     this.current = null;
    },
    assertOwned: async () => {}
   });
  } finally { this.locked = false; }
 }
}

function expectedState(): State {
 const state = fixture();
 // Both histories use valid synthetic records, differing only in order.
 state.activity = ['a', 'b'].map(id => ({
  id: `event-${id}`, actorId: 'alice', action: 'UPDATE_TASK',
  entityId: 'task1', detail: `synthetic ${id}`, createdAt: NOW,
  requestId: '', requestHash: '', result: {id:'task1',version:1}, changes: {}
 }));
 return state;
}

async function prepareUncertain(expected: State, observed: State, before = fixture()) {
 const control = new SyntheticControl();
 let stored = structuredClone(before);
 let calls = 0;
 const inner = {
  load: async () => structuredClone(stored),
  save: async (actualBefore: State, actualAfter: State) => {
   calls++;
   assert.deepEqual(actualBefore, before);
   assert.deepEqual(actualAfter, expected);
   stored = structuredClone(observed);
   throw Error('synthetic response lost');
  }
 };
 const writer = new ControlledStore(inner, control);
 await assert.rejects(writer.withWriter(() => writer.save(before, expected)), /synthetic response lost/);
 assert.ok(control.current);
 assert.equal(control.completed.length, 0);
 assert.equal(calls, 1);
 return {control, inner, calls: () => calls};
}

test('negative control: reordered activity falsely settles a synthetic pending barrier', async () => {
 const expected = expectedState();
 const observed = structuredClone(expected);
 observed.activity.reverse();
 validateState(expected);validateState(observed);
 assert.deepEqual(publicData(expected).activity.map(item=>item.id), ['event-a','event-b']);
 assert.deepEqual(publicData(observed).activity.map(item=>item.id), ['event-b','event-a']);
 assert.notDeepEqual(observed.activity.slice(-100), expected.activity.slice(-100));
 assert.notEqual(observed.activity.at(-1)?.id, expected.activity.at(-1)?.id);
 assert.equal(stateFingerprint(observed), stateFingerprint(expected));

 const {control, inner, calls} = await prepareUncertain(expected, observed);
 const pending = structuredClone(control.current!);
 assert.equal(pending.expectedFingerprint, stateFingerprint(expected));
 const restarted = new ControlledStore(inner, control);
 const loaded = await restarted.withWriter(() => restarted.load());
 assert.deepEqual(loaded, observed);
 assert.notDeepEqual(loaded.activity, expected.activity);
 assert.equal(control.current, null);
 assert.deepEqual(control.completed, [pending]);
 assert.equal(calls(), 1);
});

test('negative control: reordered nested due history also settles a synthetic pending barrier', async () => {
 let before=materializeCurrent(fixture());
 before=applyCommand(before,'alice',envelope({type:'TRANSITION_TASK',id:'task1',version:1,status:'IN_PROGRESS'}),NOW).state;
 before=applyCommand(before,'alice',envelope({type:'REQUEST_TASK_DUE_CHANGE',taskId:'task1',taskVersion:2,toDueDate:'2026-09-20',reasonCategory:'EXTERNAL_DEPENDENCY',reasonDetail:'Synthetic dependency'}),NOW).state;
 const request=taskScheduleDocument(before,'task1')!.dueChanges[0];
 before=applyCommand(before,'pm',envelope({type:'DECIDE_TASK_DUE_CHANGE',taskId:'task1',taskVersion:2,requestId:request.id,requestVersion:1,approved:true,decisionNote:'Approved'}),NOW).state;
 const expected=applyCommand(before,'pm',envelope({type:'CHANGE_TASK_DUE',taskId:'task1',taskVersion:3,toDueDate:'2026-09-22',reasonCategory:'CUSTOMER_REQUEST',reasonDetail:'Synthetic customer request'}),NOW).state;
 const observed=structuredClone(expected);
 const row=observed.current!.find(item=>item.kind==='schedule'&&item.entityId==='task1')!;
 const document=row.body.document as {dueChanges:unknown[]};
 document.dueChanges.reverse();
 validateState(expected);validateState(observed);
 assert.deepEqual(taskScheduleView(expected,'task1').dueChanges.map(item=>item.toDueDate),['2026-09-20','2026-09-22']);
 assert.deepEqual(taskScheduleView(observed,'task1').dueChanges.map(item=>item.toDueDate),['2026-09-22','2026-09-20']);
 assert.equal(stateFingerprint(observed),stateFingerprint(expected));
 const {control,inner,calls}=await prepareUncertain(expected,observed,before);
 const pending=structuredClone(control.current!);
 const restarted=new ControlledStore(inner,control);
 const loaded=await restarted.withWriter(()=>restarted.load());
 assert.deepEqual(loaded,observed);
 assert.equal(control.current,null);assert.deepEqual(control.completed,[pending]);assert.equal(calls(),1);
});

test('synthetic value change leaves the pending barrier unresolved', async () => {
 const expected = expectedState();
 const observed = structuredClone(expected);
 observed.tasks[0].title = 'Different synthetic title';
 assert.notEqual(stateFingerprint(observed), stateFingerprint(expected));

 const {control, inner, calls} = await prepareUncertain(expected, observed);
 const pending = structuredClone(control.current!);
 const restarted = new ControlledStore(inner, control);
 await assert.rejects(restarted.withWriter(() => restarted.load()), /WRITE_UNCERTAIN/);
 assert.deepEqual(control.current, pending);
 assert.equal(control.completed.length, 0);
 assert.equal(calls(), 1);
});

test('negative control: SheetsStore unblocks after observing reordered synthetic rows', async () => {
 const expected=decodeState(encodeState(expectedState()));
 const before=structuredClone(expected);before.activity=before.activity.slice(0,1);
 const observedTables=encodeState(expected);
 observedTables.ActivityLog=[observedTables.ActivityLog[0],...observedTables.ActivityLog.slice(1).reverse()];
 const observed=decodeState(observedTables);
 assert.deepEqual(publicData(expected).activity.map(item=>item.id),['event-a','event-b']);
 assert.deepEqual(publicData(observed).activity.map(item=>item.id),['event-b','event-a']);
 let writes=0;
 const metadata=Object.fromEntries(Object.keys(SCHEMAS).map((name,sheetId)=>[name,{sheetId,rowCount:20001}]));
 const store=new SheetsStore({
  readTables:async()=>structuredClone(observedTables),metadata:async()=>metadata,
  batchWrite:async()=>{if(++writes===1)throw Error('synthetic response lost');}
 });
 await assert.rejects(store.save(before,expected),{code:'WRITE_UNCERTAIN'});
 assert.equal(writes,1);
 const loaded=await store.load();assert.deepEqual(loaded,observed);
 const next=structuredClone(loaded);next.activity.push({...next.activity[0],id:'event-c'});
 await store.save(loaded,next);
 assert.equal(writes,2,'A reordered state incorrectly released the in-memory uncertainty barrier');
});
