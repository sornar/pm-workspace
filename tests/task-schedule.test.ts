import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {fixture,envelope} from './fixtures.ts';

const at=(day:string,hour='03:00:00')=>`${day}T${hour}.000Z`;
const run=(state:ReturnType<typeof fixture>,actor:string,command:any,now=at('2026-09-12'))=>applyCommand(state,actor,envelope(command),now).state;
const actual=(overrides:Record<string,unknown>={})=>({type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'alice',workDate:'2026-09-12',workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',actualHours:2,note:'',...overrides});
const schedule=(state:any,taskId='task1')=>state.current?.find((row:any)=>row.kind==='schedule'&&row.entityId===taskId)?.body.document;
const scheduleView=(state:any,taskId='task1')=>(publicData(state,false,undefined, 'alice') as any).taskSchedules?.[taskId];

function started(){
 let state=materializeCurrent(fixture());
 state=(run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:1,status:'IN_PROGRESS'},at('2026-09-12')) as any);
 return state;
}

test('Work Started prioritizes earliest task FTE workDate over first IN_PROGRESS evidence',()=>{
 let state=started();
 assert.equal(schedule(state)?.firstInProgressDate,'2026-09-12');
 assert.equal(scheduleView(state)?.workStartedDate,'2026-09-12');
 assert.equal(scheduleView(state)?.workStartedSource,'STATUS_TRANSITION');
 state=run(state as any,'alice',actual({workDate:'2026-09-10'}),at('2026-09-12')) as any;
 assert.equal(scheduleView(state)?.workStartedDate,'2026-09-10');
 assert.equal(scheduleView(state)?.workStartedSource,'FTE_ACTUAL');
});

test('review delivery requires Actual, freezes Work Finished/Due, and PM approval only closes it',()=>{
 let state=materializeCurrent(fixture());state.tasks[0].requiresReview=true;
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:1,status:'IN_PROGRESS'},at('2026-09-12')) as any;
 assert.throws(()=>run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:2,status:'IN_REVIEW'},at('2026-09-12')),/Actual|ACTUAL/i);
 state=run(state as any,'alice',actual({workDate:'2026-09-12'}),at('2026-09-12')) as any;
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:2,status:'IN_REVIEW'},at('2026-09-12')) as any;
 let attempt=schedule(state).deliveries[0];
 assert.equal(attempt.status,'SUBMITTED');assert.equal(attempt.dueDate,'2026-09-13');assert.equal(attempt.workFinishedDate,'2026-09-12');assert.equal(attempt.closedAt,'');
 state=run(state as any,'pm',{type:'APPROVE_TASK',id:'task1',version:3,feedback:''},at('2026-09-15')) as any;
 attempt=schedule(state).deliveries[0];
 assert.equal(attempt.status,'CLOSED');assert.equal(attempt.workFinishedDate,'2026-09-12');assert.equal(attempt.dueDate,'2026-09-13');assert.equal(attempt.closedAt,at('2026-09-15'));assert.equal(attempt.closedBy,'pm');
});

test('no-review Done requires Actual and closes a delivery attempt immediately',()=>{
 let state=started();
 assert.throws(()=>run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:2,status:'DONE'},at('2026-09-12')),/Actual|ACTUAL/i);
 state=run(state as any,'alice',actual(),at('2026-09-12')) as any;
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:2,status:'DONE'},at('2026-09-12')) as any;
 const attempt=schedule(state).deliveries[0];
 assert.equal(attempt.status,'CLOSED');assert.equal(attempt.submittedAt,at('2026-09-12'));assert.equal(attempt.closedAt,at('2026-09-12'));assert.equal(attempt.workFinishedDate,'2026-09-12');
});

test('started tasks use audited Due workflow and freeze direct Planned Start / Due edits',()=>{
 let state=started();
 assert.throws(()=>run(state as any,'alice',{type:'UPDATE_TASK',id:'task1',version:2,patch:{dueDate:'2026-09-20'}},at('2026-09-12')),/Due|schedule|started/i);
 assert.throws(()=>run(state as any,'alice',{type:'UPDATE_TASK',id:'task1',version:2,patch:{plannedStartDate:'2026-09-11'}},at('2026-09-12')),/Planned|schedule|started/i);
 state=run(state as any,'alice',{type:'REQUEST_TASK_DUE_CHANGE',taskId:'task1',taskVersion:2,toDueDate:'2026-09-20',reasonCategory:'EXTERNAL_DEPENDENCY',reasonDetail:'Supplier dependency'},at('2026-09-12')) as any;
 const request=schedule(state).dueChanges[0];assert.equal(state.tasks[0].dueDate,'2026-09-13');assert.equal(request.status,'REQUESTED');assert.equal(request.fromDueDate,'2026-09-13');
 state=run(state as any,'pm',{type:'DECIDE_TASK_DUE_CHANGE',taskId:'task1',taskVersion:2,requestId:request.id,requestVersion:1,approved:true,decisionNote:'Approved'},at('2026-09-12')) as any;
 assert.equal(state.tasks[0].dueDate,'2026-09-20');assert.equal(schedule(state).dueChanges[0].status,'APPROVED');
 state=run(state as any,'pm',{type:'CHANGE_TASK_DUE',taskId:'task1',taskVersion:3,toDueDate:'2026-09-22',reasonCategory:'CUSTOMER_REQUEST',reasonDetail:'Customer requested revised date'},at('2026-09-12')) as any;
 assert.equal(state.tasks[0].dueDate,'2026-09-22');assert.equal(schedule(state).dueChanges.at(-1).status,'APPROVED');assert.equal(schedule(state).dueChanges.at(-1).requestedBy,'pm');assert.equal(schedule(state).dueChanges.at(-1).decidedBy,'pm');
});

test('Due cannot change after Review submission until the task is returned or reopened',()=>{
 let state=materializeCurrent(fixture());state.tasks[0].requiresReview=true;
 state=run(state as any,'alice',actual(),at('2026-09-12')) as any;
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:1,status:'IN_PROGRESS'},at('2026-09-12')) as any;
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:2,status:'IN_REVIEW'},at('2026-09-12')) as any;
 assert.throws(()=>run(state as any,'pm',{type:'CHANGE_TASK_DUE',taskId:'task1',taskVersion:3,toDueDate:'2026-09-20',reasonCategory:'OTHER',reasonDetail:'Late change'},at('2026-09-12')),/review|reopen|return|Due/i);
 assert.throws(()=>run(state as any,'alice',{type:'REQUEST_TASK_DUE_CHANGE',taskId:'task1',taskVersion:3,toDueDate:'2026-09-20',reasonCategory:'OTHER',reasonDetail:'Late change'},at('2026-09-12')),/review|reopen|return|Due/i);
});

test('historical Actual correction is allowed but new execution after Work Finished requires reopen',()=>{
 let state=started();
 state=run(state as any,'alice',actual(),at('2026-09-12')) as any;
 const entry=state.fte.actualEntries[0];
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:2,status:'DONE'},at('2026-09-12')) as any;
 state=run(state as any,'alice',{type:'SAVE_FTE_ACTUAL',id:entry.id,expectedVersion:1,memberId:'alice',workDate:'2026-09-12',workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',actualHours:3,note:'Correction'},at('2026-09-13')) as any;
 assert.equal(state.fte.actualEntries[0].actualHours,3);assert.equal(schedule(state).deliveries[0].workFinishedDate,'2026-09-12');
 assert.throws(()=>run(state as any,'alice',actual({workDate:'2026-09-13'}),at('2026-09-13')),/reopen|Work Finished|execution/i);
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:3,status:'IN_PROGRESS'},at('2026-09-13')) as any;
 state=run(state as any,'alice',actual({workDate:'2026-09-13'}),at('2026-09-13')) as any;
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:4,status:'DONE'},at('2026-09-13')) as any;
 assert.equal(schedule(state).deliveries.length,2);assert.equal(schedule(state).deliveries[1].workFinishedDate,'2026-09-13');assert.equal(scheduleView(state).workStartedDate,'2026-09-12');
});

test('a delivered task cannot delete its final Actual evidence',()=>{
 let state=started();state=run(state as any,'alice',actual(),at('2026-09-12')) as any;const entry=state.fte.actualEntries[0];state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:2,status:'DONE'},at('2026-09-12')) as any;
 assert.throws(()=>run(state as any,'alice',{type:'DELETE_FTE_ACTUAL',id:entry.id,version:1},at('2026-09-13')),/Actual|evidence|delivery/i);
});

test('schedule metrics use working-day variance and remain separate from effort',()=>{
 let state=materializeCurrent(fixture());(state.tasks[0] as any).plannedStartDate='2026-09-11';state.tasks[0].dueDate='2026-09-16';
 state=run(state as any,'alice',actual({workDate:'2026-09-14',actualHours:3}),at('2026-09-14')) as any;
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:1,status:'IN_PROGRESS'},at('2026-09-14')) as any;
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:2,status:'DONE'},at('2026-09-14')) as any;
 const view=scheduleView(state);assert.equal(view.workStartedDate,'2026-09-14');assert.equal(view.startVarianceWorkingDays,1);assert.equal(view.latestDelivery.deliveryVarianceWorkingDays,-2);assert.equal(view.latestDelivery.onTime,true);
 const effort=(publicData(state,false,undefined,'alice') as any).tasks.find((row:any)=>row.id==='task1');assert.equal(effort.dueDate,'2026-09-16');
});

test('On-time classification follows working-day variance across non-working weekends',()=>{
 let state=materializeCurrent(fixture());state.tasks[0].dueDate='2026-09-11';
 state=run(state as any,'alice',actual({workDate:'2026-09-12'}),at('2026-09-12')) as any;
 state=run(state as any,'alice',{type:'TRANSITION_TASK',id:'task1',version:1,status:'DONE'},at('2026-09-12')) as any;
 const delivery=scheduleView(state).latestDelivery;assert.equal(delivery.deliveryVarianceWorkingDays,0);assert.equal(delivery.onTime,true);
});

test('schedule migration adds explicit Planned Start and keeps schedule documents private',async()=>{
 const sql=await readFile(new URL('../supabase/migrations/20260917213000_task_schedule_performance.sql',import.meta.url),'utf8');
 assert.match(sql,/add column "plannedStartDate" date/i);assert.match(sql,/create table pm_workspace\.pm_schedule_documents/i);assert.match(sql,/foreign key\(scope,id\) references pm_workspace\.pm_tasks\(scope,id\) deferrable initially deferred/i);assert.match(sql,/enable row level security/i);assert.match(sql,/revoke all on pm_workspace\.pm_schedule_documents from public,anon,authenticated/i);assert.match(sql,/grant select,insert,update on pm_workspace\.pm_schedule_documents to pm_workspace_writer/i);
});
