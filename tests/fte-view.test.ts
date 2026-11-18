import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,task} from './fixtures.ts';
import {fteActualDetail,fteMemberDetail,fteRequests,fteReviewQueue,fteSummary,fteTaskDetail} from '../src/domain/fte-view.ts';

const WEEK='2026-09-14';
const CREATED='2026-09-16T03:00:00.000Z';

function fteFixture(){
 const state=fixture();
 state.members.push({id:'admin',name:'ADMIN',email:'admin@example.invalid',googleSub:'sub-admin',role:'PM',active:true,version:1,createdAt:CREATED,defaultWeeklyCapacityHours:null});
 state.current=[
  {id:'ws-a',kind:'workstream',entityId:'WS_A',body:{id:'WS_A',teamId:'TEAM_A',name:'Ordering A',description:'',version:1,active:true}},
  {id:'ws-b',kind:'workstream',entityId:'WS_B',body:{id:'WS_B',teamId:'TEAM_B',name:'Ordering B',description:'',version:1,active:true}}
 ];
 state.tasks=[
  task('taskA','alice',{title:'Task A',workstream:'WS_A',projectId:'project-a',workType:'BAU',estimatedHours:12}),
  task('taskB','bob',{title:'Task B',workstream:'WS_B',projectId:'project-b',workType:'PROJECT',estimatedHours:8})
 ];
 state.members.find(m=>m.id==='alice')!.defaultWeeklyCapacityHours=40;
 state.members.find(m=>m.id==='bob')!.defaultWeeklyCapacityHours=0;
 state.members.find(m=>m.id==='pm')!.defaultWeeklyCapacityHours=40;
 state.fte.supporters.push(
  {taskId:'taskA',memberId:'bob',active:true,version:1,createdBy:'alice',createdAt:CREATED,updatedAt:CREATED},
  {taskId:'taskB',memberId:'alice',active:true,version:1,createdBy:'bob',createdAt:CREATED,updatedAt:CREATED}
 );
 state.fte.planAllocations.push(
  {id:'plan-a-alice',memberId:'alice',weekStart:WEEK,workType:'BAU',taskId:'taskA',plannedHours:20,version:1,createdBy:'alice',createdAt:CREATED,updatedAt:CREATED},
  {id:'plan-a-bob',memberId:'bob',weekStart:WEEK,workType:'BAU',taskId:'taskA',plannedHours:4,version:1,createdBy:'alice',createdAt:CREATED,updatedAt:CREATED},
  {id:'plan-b-alice',memberId:'alice',weekStart:WEEK,workType:'PROJECT',taskId:'taskB',plannedHours:16,version:1,createdBy:'bob',createdAt:CREATED,updatedAt:CREATED},
  {id:'plan-adhoc-alice',memberId:'alice',weekStart:WEEK,workType:'ADHOC',taskId:'',plannedHours:4,version:1,createdBy:'pm',createdAt:CREATED,updatedAt:CREATED}
 );
 state.fte.actualEntries.push(
  {id:'actual-a-alice',memberId:'alice',workDate:'2026-09-16',workType:'BAU',taskId:'taskA',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:22,note:'Alice private note',version:1,createdBy:'alice',createdAt:CREATED,updatedAt:CREATED},
  {id:'actual-a-bob',memberId:'bob',workDate:'2026-09-16',workType:'BAU',taskId:'taskA',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:3,note:'Bob private note',version:1,createdBy:'bob',createdAt:CREATED,updatedAt:CREATED},
  {id:'actual-b-alice',memberId:'alice',workDate:'2026-09-17',workType:'PROJECT',taskId:'taskB',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:18,note:'Supporter project detail',version:1,createdBy:'alice',createdAt:CREATED,updatedAt:CREATED},
  {id:'actual-adhoc-alice',memberId:'alice',workDate:'2026-09-18',workType:'ADHOC',taskId:'',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:6,note:'Incident detail',version:1,createdBy:'alice',createdAt:CREATED,updatedAt:CREATED}
 );
 return state;
}

test('FTE excludes administrative-only members without work or FTE participation',()=>{
 const state=fteFixture(),actor=state.members.find(m=>m.id==='pm')!;
 const view=fteSummary(state,actor,WEEK,{});
 assert.equal(view.rows.some(row=>row.memberId==='admin'),false);
 assert.deepEqual(view.memberOptions.map(row=>row.id),['pm','alice','bob']);
});

test('team summary exposes aggregate Actual | Plan and full capacity without raw notes',()=>{
 const state=fteFixture(),actor=state.members.find(m=>m.id==='pm')!;
 const view=fteSummary(state,actor,WEEK,{});
 const alice=view.rows.find(row=>row.memberId==='alice')!;
 assert.deepEqual(alice.actual,{BAU:22,PROJECT:18,ADHOC:6,total:46});
 assert.deepEqual(alice.plan,{BAU:20,PROJECT:16,ADHOC:4,total:40});
 assert.equal(alice.capacityHours,40);
 assert.equal(alice.actualFte,1.15);
 assert.equal(alice.utilization,1.15);
 assert.equal(alice.status,'OVER_CAPACITY');
 assert.equal(alice.warning,null);
 const bob=view.rows.find(row=>row.memberId==='bob')!;
 assert.equal(bob.capacityHours,0);assert.equal(bob.actualFte,null);assert.equal(bob.planFte,null);assert.match(bob.warning??'',/capacity/i);
 assert.equal(JSON.stringify(view).includes('private note'),false);
 assert.equal(JSON.stringify(view).includes('actualEntries'),false);
});

test('summary exposes dashboard signals, work type mix, overload counts, and ordered six-week trend',()=>{
 const state=fteFixture(),actor=state.members.find(m=>m.id==='pm')!;
 const view=fteSummary(state,actor,WEEK,{});
 assert.equal(view.signals.capacityHours,80);
 assert.equal(view.signals.actualHours,49);assert.equal(view.signals.plannedHours,44);
 assert.equal(view.signals.actualFte,49/80);assert.equal(view.signals.planFte,44/80);
 assert.deepEqual(view.signals.workTypeMix,{BAU:{actual:25,plan:24},PROJECT:{actual:18,plan:16},ADHOC:{actual:6,plan:4}});
 assert.equal(view.signals.overCapacityMembers,1);assert.equal(view.signals.overEstimateTasks,2);
 assert.equal(view.trend.length,6);assert.equal(view.trend.at(-1)?.weekStart,WEEK);
 assert.deepEqual(view.trend.map(row=>row.weekStart),[...view.trend.map(row=>row.weekStart)].sort());
});

test('weekly project effort groups only task-linked ledgers and preserves filters without raw notes',()=>{
 const state=fteFixture(),actor=state.members.find(m=>m.id==='pm')!;
 const view=fteSummary(state,actor,WEEK,{});
 assert.deepEqual(view.projectEffort,[
  {projectId:'project-a',plannedHours:24,actualHours:25,planEntryCount:2,actualEntryCount:2},
  {projectId:'project-b',plannedHours:16,actualHours:18,planEntryCount:1,actualEntryCount:1}
 ]);
 assert.deepEqual(fteSummary(state,actor,WEEK,{teamId:'TEAM_A',memberId:'bob'}).projectEffort,[{projectId:'project-a',plannedHours:4,actualHours:3,planEntryCount:1,actualEntryCount:1}]);
 assert.deepEqual(fteSummary(state,actor,WEEK,{workType:'PROJECT'}).projectEffort,[{projectId:'project-b',plannedHours:16,actualHours:18,planEntryCount:1,actualEntryCount:1}]);
 assert.deepEqual(fteSummary(state,actor,'2026-09-21',{}).projectEffort,[]);
 assert.equal(JSON.stringify(view.projectEffort).includes('private note'),false);
});

test('project effort distinguishes recorded zero plan from missing entries',()=>{
 const state=fteFixture(),actor=state.members.find(m=>m.id==='pm')!;
 state.fte.planAllocations=state.fte.planAllocations.filter(row=>row.taskId==='taskB').map(row=>({...row,plannedHours:0}));
 state.fte.actualEntries=[];
 assert.deepEqual(fteSummary(state,actor,WEEK,{}).projectEffort,[{projectId:'project-b',plannedHours:0,actualHours:0,planEntryCount:1,actualEntryCount:0}]);
});

test('project effort follows enforced task visibility for Team PM and Team Member',()=>{
 const state=fteFixture();
 state.access={workspaceRoles:[],teamMemberships:[
  {id:'tm-pm',memberId:'pm',teamId:'TEAM_A',role:'TEAM_PM',active:true,version:1,createdAt:CREATED,updatedAt:CREATED,source:'MANUAL'},
  {id:'tm-alice',memberId:'alice',teamId:'TEAM_A',role:'TEAM_MEMBER',active:true,version:1,createdAt:CREATED,updatedAt:CREATED,source:'MANUAL'}
 ],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:CREATED,updatedBy:'pm'}};
 for(const id of ['pm','alice']){
  const view=fteSummary(state,state.members.find(row=>row.id===id)!,WEEK,{});
  assert.deepEqual(view.projectEffort,[{projectId:'project-a',plannedHours:24,actualHours:25,planEntryCount:2,actualEntryCount:2}]);
  assert.equal(JSON.stringify(view.projectEffort).includes('project-b'),false);
 }
});

test('Actual Detail export projection is PM-wide but member-self only and preserves approved columns',()=>{
 const state=fteFixture(),pm=state.members.find(m=>m.id==='pm')!,alice=state.members.find(m=>m.id==='alice')!;
 const all=fteActualDetail(state,pm,WEEK,{});assert.equal(all.length,4);assert.ok(all.some(row=>row.note==='Bob private note'));
 const own=fteActualDetail(state,alice,WEEK,{});assert.equal(own.length,3);assert.equal(own.some(row=>row.member==='bob'),false);assert.equal(own.some(row=>row.note==='Bob private note'),false);
 assert.deepEqual(own.find(row=>row.taskId==='taskA'),{date:'2026-09-16',member:'alice',workType:'BAU',taskId:'taskA',task:'Task A',project:'project-a',taskPlannedStart:'',taskDue:'2026-09-13',taskWorkStarted:'2026-09-16',taskWorkFinished:'',taskClosedAt:'',role:'OWNER',entryMode:'DURATION',start:'',end:'',elapsed:null,creditedHours:22,note:'Alice private note',approvalStatus:'OPEN'});
 assert.equal(own.find(row=>row.taskId==='taskB')?.role,'SUPPORTER');assert.equal(own.find(row=>row.taskId==='')?.role,'UNALLOCATED');
 assert.throws(()=>fteActualDetail(state,alice,WEEK,{memberId:'bob'}),/FORBIDDEN/);
});

test('summary filters effort by current Task team/workstream while retaining full weekly capacity denominator',()=>{
 const state=fteFixture(),actor=state.members.find(m=>m.id==='pm')!;
 const team=fteSummary(state,actor,WEEK,{teamId:'TEAM_A'});
 const alice=team.rows.find(row=>row.memberId==='alice')!;
 assert.deepEqual(alice.actual,{BAU:22,PROJECT:0,ADHOC:0,total:22});
 assert.deepEqual(alice.plan,{BAU:20,PROJECT:0,ADHOC:0,total:20});
 assert.equal(alice.capacityHours,40);assert.equal(alice.utilization,0.55);assert.equal(team.filteredUtilization,true);
 const pm=team.rows.find(row=>row.memberId==='pm')!;assert.equal(pm.capacityHours,40);assert.equal(pm.actual.total,0);
 const workstream=fteSummary(state,actor,WEEK,{workstreamId:'WS_B'});
 assert.equal(workstream.rows.find(row=>row.memberId==='alice')!.actual.PROJECT,18);
 assert.equal(workstream.rows.find(row=>row.memberId==='alice')!.actual.ADHOC,0);
});

test('member detail is PM-or-self only and dimensions come from current Task relationships',()=>{
 const state=fteFixture(),alice=state.members.find(m=>m.id==='alice')!,bob=state.members.find(m=>m.id==='bob')!,pm=state.members.find(m=>m.id==='pm')!;
 const self=fteMemberDetail(state,alice,'alice',WEEK);
 assert.equal(self.actualEntries.find(row=>row.id==='actual-b-alice')?.dimensions.teamId,'TEAM_B');
 assert.equal(self.actualEntries.find(row=>row.id==='actual-b-alice')?.dimensions.workstreamId,'WS_B');
 assert.equal(self.actualEntries.find(row=>row.id==='actual-b-alice')?.dimensions.projectId,'project-b');
 assert.equal(self.actualEntries.find(row=>row.id==='actual-b-alice')?.dimensions.taskId,'taskB');
 assert.throws(()=>fteMemberDetail(state,bob,'alice',WEEK),/FORBIDDEN/);
 assert.equal(fteMemberDetail(state,pm,'alice',WEEK).member.id,'alice');
});

test('Task Owner sees all participant raw effort; supporter sees only own raw effort plus aggregate totals; PM sees all',()=>{
 const state=fteFixture(),alice=state.members.find(m=>m.id==='alice')!,bob=state.members.find(m=>m.id==='bob')!,pm=state.members.find(m=>m.id==='pm')!;
 const owner=fteTaskDetail(state,alice,'taskA');
 assert.deepEqual(owner.actualEntries.map(row=>row.memberId).sort(),['alice','bob']);
 assert.equal(owner.summary.actual,25);assert.equal(owner.summary.plan,24);
 const supporter=fteTaskDetail(state,bob,'taskA');
 assert.deepEqual(supporter.actualEntries.map(row=>row.memberId),['bob']);
 assert.deepEqual(supporter.planAllocations.map(row=>row.memberId),['bob']);
 assert.equal(supporter.summary.actual,25);assert.equal(supporter.summary.plan,24);
 assert.deepEqual(fteTaskDetail(state,pm,'taskA').actualEntries.map(row=>row.memberId).sort(),['alice','bob']);
 const outsider={...bob,id:'outsider'};
 assert.throws(()=>fteTaskDetail(state,outsider as any,'taskA'),/FORBIDDEN/);
});

test('review and request projections expose only actionable or owned records',()=>{
 const state=fteFixture(),alice=state.members.find(m=>m.id==='alice')!,bob=state.members.find(m=>m.id==='bob')!,pm=state.members.find(m=>m.id==='pm')!;
 state.fte.ownerReviews.push(
  {id:'review-a',memberId:'bob',weekStart:WEEK,taskId:'taskA',ownerId:'alice',status:'PENDING',reviewedSubmissionVersion:1,reviewedActualHash:'hash-a',comment:'',decidedAt:'',version:1},
  {id:'review-b',memberId:'alice',weekStart:WEEK,taskId:'taskB',ownerId:'bob',status:'PENDING',reviewedSubmissionVersion:1,reviewedActualHash:'hash-b',comment:'',decidedAt:'',version:1}
 );
 state.fte.weekSheets.push({memberId:'alice',weekStart:WEEK,status:'READY_FOR_PM',version:2,submittedAt:CREATED,closedAt:'',closedBy:''});
 state.fte.capacityRequests.push(
  {id:'cap-own',memberId:'alice',weekStart:WEEK,currentCapacityHours:40,requestedCapacityHours:32,reasonCategory:'LEAVE',reasonDetail:'Own reason',status:'REQUESTED',requestedBy:'alice',requestedAt:CREATED,decidedBy:'',decidedAt:'',decisionNote:'',version:1},
  {id:'cap-bob',memberId:'bob',weekStart:WEEK,currentCapacityHours:0,requestedCapacityHours:8,reasonCategory:'OTHER',reasonDetail:'Bob reason',status:'REQUESTED',requestedBy:'bob',requestedAt:CREATED,decidedBy:'',decidedAt:'',decisionNote:'',version:1}
 );
 state.fte.planRequests.push(
  {id:'plan-req-a',allocationId:'plan-a-bob',memberId:'bob',taskId:'taskA',weekStart:WEEK,currentHours:4,requestedHours:5,reason:'More work',status:'REQUESTED',requestedBy:'bob',requestedAt:CREATED,decidedBy:'',decidedAt:'',decisionNote:'',version:1},
  {id:'plan-req-b',allocationId:'plan-b-alice',memberId:'alice',taskId:'taskB',weekStart:WEEK,currentHours:16,requestedHours:12,reason:'Less work',status:'REQUESTED',requestedBy:'alice',requestedAt:CREATED,decidedBy:'',decidedAt:'',decisionNote:'',version:1}
 );
 assert.deepEqual(fteReviewQueue(state,alice,WEEK).ownerReviews.map(r=>r.id),['review-a']);
 assert.equal(fteReviewQueue(state,alice,WEEK).pmFinal.length,0);
 assert.equal(fteReviewQueue(state,pm,WEEK).ownerReviews.length,2);
 assert.equal(fteReviewQueue(state,pm,WEEK).pmFinal.length,1);
 const aliceRequests=fteRequests(state,alice,WEEK);
 assert.deepEqual(aliceRequests.capacityRequests.map(r=>r.id),['cap-own']);
 assert.deepEqual(aliceRequests.planRequests.map(r=>r.id).sort(),['plan-req-a','plan-req-b']);
 const bobRequests=fteRequests(state,bob,WEEK);
 assert.deepEqual(bobRequests.capacityRequests.map(r=>r.id),['cap-bob']);
 assert.deepEqual(bobRequests.planRequests.map(r=>r.id).sort(),['plan-req-a','plan-req-b']);
 assert.equal(fteRequests(state,pm,WEEK).capacityRequests.length,2);
 assert.equal(fteRequests(state,pm,WEEK).planRequests.length,2);
});
