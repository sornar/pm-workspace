import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {fixture,envelope,NOW} from './fixtures.ts';

test('PM sets default capacity; member requests weekly adjustment; only PM decides',()=>{
 const s=applyCommand(fixture(),'pm',envelope({type:'SET_MEMBER_CAPACITY',memberId:'alice',memberVersion:1,hours:40} as any),NOW).state;
 assert.equal(s.members.find(m=>m.id==='alice')?.defaultWeeklyCapacityHours,40);
 const request=applyCommand(s,'alice',envelope({type:'REQUEST_CAPACITY_ADJUSTMENT',weekStart:'2026-09-14',requestedHours:32,reasonCategory:'TRAINING',reasonDetail:'Training'} as any),NOW);
 assert.throws(()=>applyCommand(request.state,'bob',envelope({type:'DECIDE_CAPACITY_ADJUSTMENT',id:request.result.id,version:1,approved:true,decisionNote:''} as any),NOW),/FORBIDDEN/);
 const approved=applyCommand(request.state,'pm',envelope({type:'DECIDE_CAPACITY_ADJUSTMENT',id:request.result.id,version:1,approved:true,decisionNote:'Approved'} as any),NOW);
 assert.equal(approved.state.fte.capacityOverrides[0].capacityHours,32);
 assert.equal(approved.state.fte.capacityRequests[0].status,'APPROVED');
});

test('Task Owner or PM manages supporters with compare-and-set membership; supporter cannot self-add',()=>{
 const base=fixture();
 assert.throws(()=>applyCommand(base,'bob',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task1',expectedMemberIds:[],memberIds:['bob']} as any),NOW),/FORBIDDEN/);
 const next=applyCommand(base,'alice',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task1',expectedMemberIds:[],memberIds:['bob']} as any),NOW).state;
 assert.equal(next.fte.supporters[0].memberId,'bob');assert.equal(next.fte.supporters[0].active,true);
 assert.throws(()=>applyCommand(next,'alice',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task1',expectedMemberIds:[],memberIds:[]} as any),NOW),/CONFLICT/);
 const removed=applyCommand(next,'pm',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task1',expectedMemberIds:['bob'],memberIds:[]} as any),NOW).state;
 assert.equal(removed.fte.supporters[0].active,false);
});

test('capacity overrides are PM-owned and capacity requests can be cancelled only by requester',()=>{
 const direct=applyCommand(fixture(),'pm',envelope({type:'SET_CAPACITY_OVERRIDE',memberId:'alice',weekStart:'2026-09-14',hours:24,reasonCategory:'LEAVE',note:'Two days leave'} as any),NOW).state;
 assert.equal(direct.fte.capacityOverrides[0].capacityHours,24);
 assert.throws(()=>applyCommand(fixture(),'alice',envelope({type:'SET_CAPACITY_OVERRIDE',memberId:'alice',weekStart:'2026-09-14',hours:24,reasonCategory:'LEAVE',note:''} as any),NOW),/FORBIDDEN/);
 const requested=applyCommand(fixture(),'alice',envelope({type:'REQUEST_CAPACITY_ADJUSTMENT',weekStart:'2026-09-14',requestedHours:32,reasonCategory:'TRAINING',reasonDetail:'Course'} as any),NOW);
 assert.throws(()=>applyCommand(requested.state,'bob',envelope({type:'CANCEL_CAPACITY_ADJUSTMENT',id:requested.result.id,version:1} as any),NOW),/FORBIDDEN/);
 const cancelled=applyCommand(requested.state,'alice',envelope({type:'CANCEL_CAPACITY_ADJUSTMENT',id:requested.result.id,version:1} as any),NOW).state;
 assert.equal(cancelled.fte.capacityRequests[0].status,'CANCELLED');
});

const CURRENT='2026-09-16T03:00:00.000Z';
test('Weekly Plan enforces task binding rules and unique unallocated buckets',()=>{
 const base=fixture();
 assert.throws(()=>applyCommand(base,'pm',envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:'2026-09-14',workType:'PROJECT',taskId:'',plannedHours:8} as any),CURRENT),/VALIDATION/);
 const bau=applyCommand(base,'pm',envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:'2026-09-14',workType:'BAU',taskId:'',plannedHours:6} as any),CURRENT);
 assert.equal(bau.state.fte.planAllocations[0].plannedHours,6);
 assert.throws(()=>applyCommand(bau.state,'pm',envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:'2026-09-14',workType:'BAU',taskId:'',plannedHours:2} as any),CURRENT),/CONFLICT/);
 assert.doesNotThrow(()=>applyCommand(bau.state,'pm',envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:'2026-09-14',workType:'ADHOC',taskId:'',plannedHours:2} as any),CURRENT));
});

test('Task Owner plans active supporters while supporter uses an adjustment request',()=>{
 let s=applyCommand(fixture(),'alice',envelope({type:'SET_TASK_SUPPORTERS',taskId:'task1',expectedMemberIds:[],memberIds:['bob']} as any),CURRENT).state;
 const plan=applyCommand(s,'alice',envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'bob',weekStart:'2026-09-14',workType:'BAU',taskId:'task1',plannedHours:8} as any),CURRENT);s=plan.state;
 assert.throws(()=>applyCommand(s,'bob',envelope({type:'SAVE_FTE_PLAN',id:plan.result.id,expectedVersion:1,memberId:'bob',weekStart:'2026-09-14',workType:'BAU',taskId:'task1',plannedHours:10} as any),CURRENT),/FORBIDDEN/);
 const request=applyCommand(s,'bob',envelope({type:'REQUEST_FTE_PLAN_ADJUSTMENT',allocationId:plan.result.id,allocationVersion:1,requestedHours:10,reason:'Need more time'} as any),CURRENT);s=request.state;
 const approved=applyCommand(s,'alice',envelope({type:'DECIDE_FTE_PLAN_ADJUSTMENT',id:request.result.id,version:1,approved:true,decisionNote:'Approved'} as any),CURRENT);
 assert.equal(approved.state.fte.planAllocations[0].plannedHours,10);
 assert.equal(approved.state.fte.planRequests[0].status,'APPROVED');
});

test('Plan adjustment decision rejects stale baseline and requester can cancel pending request',()=>{
 const created=applyCommand(fixture(),'pm',envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:'2026-09-14',workType:'BAU',taskId:'task1',plannedHours:5} as any),CURRENT);
 const request=applyCommand(created.state,'alice',envelope({type:'REQUEST_FTE_PLAN_ADJUSTMENT',allocationId:created.result.id,allocationVersion:1,requestedHours:7,reason:'More effort'} as any),CURRENT);
 const changed=applyCommand(request.state,'pm',envelope({type:'SAVE_FTE_PLAN',id:created.result.id,expectedVersion:1,memberId:'alice',weekStart:'2026-09-14',workType:'BAU',taskId:'task1',plannedHours:6} as any),CURRENT);
 assert.throws(()=>applyCommand(changed.state,'pm',envelope({type:'DECIDE_FTE_PLAN_ADJUSTMENT',id:request.result.id,version:1,approved:true,decisionNote:''} as any),CURRENT),/CONFLICT/);
 const separate=applyCommand(created.state,'alice',envelope({type:'REQUEST_FTE_PLAN_ADJUSTMENT',allocationId:created.result.id,allocationVersion:1,requestedHours:7,reason:'Cancel me'} as any),CURRENT);
 const cancelled=applyCommand(separate.state,'alice',envelope({type:'CANCEL_FTE_PLAN_ADJUSTMENT',id:separate.result.id,version:1} as any),CURRENT);
 assert.equal(cancelled.state.fte.planRequests[0].status,'CANCELLED');
});

test('past-week Plan remains locked even when an exceptional Actual backfill window exists',()=>{
 const state=fixture();state.fte.reopenWindows.push({id:'reopen1',memberId:'alice',weekStart:'2026-09-07',reasonCategory:'EMERGENCY',reasonDetail:'Outage',openedBy:'pm',openedAt:'2026-09-16T00:00:00.000Z',expiresAt:'2026-09-18T00:00:00.000Z',closedAt:'',version:1});
 assert.throws(()=>applyCommand(state,'pm',envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:'2026-09-07',workType:'BAU',taskId:'',plannedHours:4} as any),CURRENT),/LOCKED|VALIDATION/);
});
