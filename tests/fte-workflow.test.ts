import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {fixture,envelope,task} from './fixtures.ts';

const NOW='2026-09-16T03:00:00.000Z';
const actual=(memberId:string,taskId:string,hours:number,extra:Record<string,unknown>={})=>({type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId,workDate:'2026-09-16',workType:taskId?'BAU':'ADHOC',taskId,entryMode:'DURATION',startTime:'',endTime:'',actualHours:hours,note:taskId?'':'Unallocated incident',...extra} as any);

test('submit routes supporter Actual to Task Owner but skips self-owned and unallocated ADHOC',()=>{
 let s=applyCommand(fixture(),'alice',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task1',expectedMemberIds:[],memberIds:['bob']} as any),NOW).state;
 s=applyCommand(s,'bob',envelope(actual('bob','task1',2)),NOW).state;
 s=applyCommand(s,'bob',envelope(actual('bob','task2',1)),NOW).state;
 s=applyCommand(s,'bob',envelope(actual('bob','',0.5)),NOW).state;
 const submitted=applyCommand(s,'bob',envelope({type:'SUBMIT_FTE_WEEK',weekStart:'2026-09-14'} as any),NOW);
 const sheet=submitted.state.fte.weekSheets[0];assert.equal(sheet.status,'OWNER_REVIEW');
 assert.equal(submitted.state.fte.ownerReviews.length,1);assert.equal(submitted.state.fte.ownerReviews[0].taskId,'task1');assert.equal(submitted.state.fte.ownerReviews[0].ownerId,'alice');
 const review=submitted.state.fte.ownerReviews[0];
 const approved=applyCommand(submitted.state,'alice',envelope({type:'REVIEW_FTE_TASK',id:review.id,version:review.version,approved:true,comment:''} as any),NOW);
 assert.equal(approved.state.fte.weekSheets[0].status,'READY_FOR_PM');
 const closed=applyCommand(approved.state,'pm',envelope({type:'FINALIZE_FTE_WEEK',memberId:'bob',weekStart:'2026-09-14',version:approved.state.fte.weekSheets[0].version,approved:true,comment:''} as any),NOW);
 assert.equal(closed.state.fte.weekSheets[0].status,'CLOSED');
});

test('weekly submit blocks provable Clock double count across overlapping entries',()=>{
 let s=applyCommand(fixture(),'alice',envelope({type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'alice',workDate:'2026-09-16',workType:'BAU',taskId:'task1',entryMode:'CLOCK',startTime:'09:00',endTime:'11:00',actualHours:2,note:''} as any),NOW).state;
 s=applyCommand(s,'alice',envelope({type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'alice',workDate:'2026-09-16',workType:'ADHOC',taskId:'',entryMode:'CLOCK',startTime:'10:00',endTime:'11:00',actualHours:1,note:'Parallel incident'} as any),NOW).state;
 assert.throws(()=>applyCommand(s,'alice',envelope({type:'SUBMIT_FTE_WEEK',weekStart:'2026-09-14'} as any),NOW),/credited effort/i);
});

test('returned Task section resets on resubmit while unaffected approved review remains valid',()=>{
 let s=fixture();s.tasks.push(task('task3','pm'));
 s=applyCommand(s,'alice',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task1',expectedMemberIds:[],memberIds:['bob']} as any),NOW).state;
 s=applyCommand(s,'pm',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task3',expectedMemberIds:[],memberIds:['bob']} as any),NOW).state;
 const a1=applyCommand(s,'bob',envelope(actual('bob','task1',2)),NOW);s=a1.state;
 s=applyCommand(s,'bob',envelope(actual('bob','task3',3)),NOW).state;
 s=applyCommand(s,'bob',envelope({type:'SUBMIT_FTE_WEEK',weekStart:'2026-09-14'} as any),NOW).state;
 const r1=s.fte.ownerReviews.find(r=>r.taskId==='task1')!,r3=s.fte.ownerReviews.find(r=>r.taskId==='task3')!;
 s=applyCommand(s,'pm',envelope({type:'REVIEW_FTE_TASK',id:r3.id,version:r3.version,approved:true,comment:''} as any),NOW).state;
 assert.throws(()=>applyCommand(s,'alice',envelope({type:'REVIEW_FTE_TASK',id:r1.id,version:r1.version,approved:false,comment:''} as any),NOW),/VALIDATION/);
 s=applyCommand(s,'alice',envelope({type:'REVIEW_FTE_TASK',id:r1.id,version:r1.version,approved:false,comment:'Please correct'} as any),NOW).state;
 assert.equal(s.fte.weekSheets[0].status,'RETURNED');
 const entry=s.fte.actualEntries.find(row=>row.taskId==='task1')!;
 s=applyCommand(s,'bob',envelope({type:'SAVE_FTE_ACTUAL',id:entry.id,expectedVersion:entry.version,memberId:'bob',workDate:entry.workDate,workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',actualHours:2.5,note:''} as any),NOW).state;
 s=applyCommand(s,'bob',envelope({type:'SUBMIT_FTE_WEEK',weekStart:'2026-09-14'} as any),NOW).state;
 assert.equal(s.fte.ownerReviews.find(r=>r.taskId==='task3')?.status,'APPROVED');
 assert.equal(s.fte.ownerReviews.find(r=>r.taskId==='task1')?.status,'PENDING');
 assert.equal(s.fte.weekSheets[0].status,'OWNER_REVIEW');
});

test('PM override requires reason and can advance a pending owner review to final close',()=>{
 let s=applyCommand(fixture(),'alice',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task1',expectedMemberIds:[],memberIds:['bob']} as any),NOW).state;
 s=applyCommand(s,'bob',envelope(actual('bob','task1',2)),NOW).state;
 s=applyCommand(s,'bob',envelope({type:'SUBMIT_FTE_WEEK',weekStart:'2026-09-14'} as any),NOW).state;
 const review=s.fte.ownerReviews[0];
 assert.throws(()=>applyCommand(s,'pm',envelope({type:'OVERRIDE_FTE_OWNER_REVIEW',id:review.id,version:review.version,reason:''} as any),NOW),/VALIDATION/);
 s=applyCommand(s,'pm',envelope({type:'OVERRIDE_FTE_OWNER_REVIEW',id:review.id,version:review.version,reason:'Owner unavailable'} as any),NOW).state;
 assert.equal(s.fte.ownerReviews[0].status,'OVERRIDDEN');assert.equal(s.fte.weekSheets[0].status,'READY_FOR_PM');
});

test('Exceptional Backfill resubmission reopens only affected review evidence and final close closes the window',()=>{
 const AFTER_GRACE='2026-09-20T17:01:00.000Z';let s=fixture();
 s=applyCommand(s,'alice',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task1',expectedMemberIds:[],memberIds:['bob']} as any),AFTER_GRACE).state;
 s=applyCommand(s,'pm',envelope({type:'OPEN_FTE_BACKFILL',memberId:'bob',weekStart:'2026-09-07',reasonCategory:'EMERGENCY',reasonDetail:'Outage',expiresAt:'2026-09-22T00:00:00.000Z'} as any),AFTER_GRACE).state;
 const oldActual={type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'bob',workDate:'2026-09-10',workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',actualHours:2,note:''} as any;
 s=applyCommand(s,'bob',envelope(oldActual),'2026-09-20T18:00:00.000Z').state;
 s=applyCommand(s,'bob',envelope({type:'SUBMIT_FTE_WEEK',weekStart:'2026-09-07'} as any),'2026-09-20T18:00:00.000Z').state;
 let review=s.fte.ownerReviews[0];s=applyCommand(s,'alice',envelope({type:'REVIEW_FTE_TASK',id:review.id,version:review.version,approved:true,comment:''} as any),'2026-09-20T18:00:00.000Z').state;
 const sheet=s.fte.weekSheets[0];s=applyCommand(s,'pm',envelope({type:'FINALIZE_FTE_WEEK',memberId:'bob',weekStart:'2026-09-07',version:sheet.version,approved:true,comment:''} as any),'2026-09-20T18:00:00.000Z').state;
 assert.ok(s.fte.reopenWindows[0].closedAt);
 s=applyCommand(s,'pm',envelope({type:'OPEN_FTE_BACKFILL',memberId:'bob',weekStart:'2026-09-07',reasonCategory:'ACCESS_INTERRUPTION',reasonDetail:'Late correction',expiresAt:'2026-09-22T12:00:00.000Z'} as any),'2026-09-20T19:00:00.000Z').state;
 const entry=s.fte.actualEntries[0];s=applyCommand(s,'bob',envelope({type:'SAVE_FTE_ACTUAL',id:entry.id,expectedVersion:entry.version,memberId:'bob',workDate:'2026-09-10',workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',actualHours:3,note:''} as any),'2026-09-20T19:10:00.000Z').state;
 s=applyCommand(s,'bob',envelope({type:'SUBMIT_FTE_WEEK',weekStart:'2026-09-07'} as any),'2026-09-20T19:10:00.000Z').state;
 review=s.fte.ownerReviews[0];assert.equal(review.status,'PENDING');assert.equal(s.fte.weekSheets[0].status,'OWNER_REVIEW');
});
