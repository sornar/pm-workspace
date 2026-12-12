import test from 'node:test';
import assert from 'node:assert/strict';
import {actorScope} from '../src/domain/access.ts';
import {projectReview,normalizeProjectReviewQuery} from '../src/domain/project-review.ts';
import {projectReviewExportRows} from '../src/domain/project-review-export.ts';
import {normalizeTaskQuery,queryTasks} from '../src/domain/task-query.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {DomainError} from '../src/domain/validation.ts';
import type {State} from '../src/domain/model.ts';
import type {GovernanceRecord} from '../src/domain/governance.ts';
import {fixture,member,task,NOW} from './fixtures.ts';

const checked=new Date('2026-10-04T17:30:00.000Z'),week='2026-09-14';
function reviewFixture():State {
 const state=fixture();
 state.projects=[{id:'project1',title:'Visible project',description:'Private project narrative',ownerId:'alice',startDate:'',dueDate:'2026-10-20',archived:false,version:1,createdAt:NOW,updatedAt:NOW}];
 state.tasks=[task('blocked','alice',{projectId:'project1',status:'BLOCKED',dueDate:'2026-10-04'}),task('due-today','alice',{projectId:'project1',dueDate:'2026-10-05'}),task('cancelled','alice',{projectId:'project1',status:'CANCELLED'})];
 state.updates=[{id:'old-follow-up',taskId:'due-today',kind:'FOLLOW_UP',message:'Private old note',authorId:'alice',createdAt:NOW}];
 state.fte.planAllocations=[{id:'allocation1',memberId:'alice',taskId:'blocked',weekStart:week,workType:'PROJECT',plannedHours:8,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW}];
 state.fte.actualEntries=[{id:'actual1',memberId:'alice',taskId:'blocked',workDate:week,workType:'PROJECT',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:2,note:'PRIVATE actual note',version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW}];
 return state;
}
const scope=(state:State,id='pm')=>actorScope(state.access,state.members.find(m=>m.id===id)!);
function scopedFixture(){
 const state=reviewFixture();
 state.access={workspaceRoles:[{id:'admin-role',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[
  {id:'alice-team',memberId:'alice',teamId:'teamA',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
  {id:'bob-team',memberId:'bob',teamId:'teamB',role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}
 ],projectTeams:['teamA','teamB'].map(teamId=>({id:'project-'+teamId,projectId:'project1',teamId,version:1,createdAt:NOW})),cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 state.current=['teamA','teamB'].map(teamId=>({id:'ws-'+teamId,kind:'workstream',entityId:'ws-'+teamId,body:{id:'ws-'+teamId,name:teamId,teamId,active:true,version:1,createdAt:NOW}}));
 state.tasks=state.tasks.map(t=>({...t,workstream:'ws-teamA'}));
 state.tasks.push(task('HIDDEN_TASK_ID','bob',{title:'HIDDEN_TASK_TITLE',projectId:'project1',workstream:'ws-teamB',status:'BLOCKED'}));
 state.projects[0].ownerId='bob';
 const record:GovernanceRecord={id:'decision1',kind:'DECISION',projectId:'project1',title:'Visible decision',ownerId:'bob',description:'PRIVATE governance narrative',mitigation:'',likelihood:1,impact:1,dueDate:'',status:'OPEN',version:1,createdBy:'bob',createdAt:NOW,updatedAt:NOW,outcome:'PROPOSED',rationale:'PRIVATE rationale',decidedBy:'',decidedAt:''};
 state.current.push({id:'gov1',kind:'governance',entityId:record.id,body:{...record}});
 return state;
}

test('past FTE week keeps current Task status explicitly labeled and never exports raw notes',()=>{
 const state=reviewFixture(),page=projectReview(state,scope(state),{projectId:'project1',weekStart:week},checked);
 assert.equal(page.latestStateCheckedAt,checked.toISOString());assert.equal(page.weekStart,week);
 assert.equal(page.facts.blocked,1);assert.equal(page.facts.overdue,1);assert.equal(page.facts.total,2);
 assert.deepEqual(page.weeklyHours,{plannedHours:8,actualHours:2,planEntryCount:1,actualEntryCount:1});
 assert.deepEqual(page.sources.fte.window,{from:week,to:'2026-09-20'});
 assert.deepEqual(page.items.find(i=>i.sourceId==='blocked')?.reasons,['BLOCKED','OVERDUE']);
 assert.ok(!JSON.stringify(page).includes('PRIVATE'));assert.ok(!JSON.stringify(page).includes('Private old note'));
});

test('blocked and overdue share one Task identity; old follow-up notes are not pending actions',()=>{
 const state=reviewFixture(),page=projectReview(state,scope(state),{projectId:'project1',weekStart:week},checked);
 assert.equal(page.items.filter(i=>i.sourceKind==='TASK'&&i.sourceId==='blocked').length,1);
 assert.equal(page.items.filter(i=>i.sourceKind==='TASK').length,1);
 assert.equal(page.items.some(i=>i.sourceId==='old-follow-up'||i.sourceId==='due-today'||i.sourceId==='cancelled'),false);
});

test('cross-Team Member projection hides unreadable Task/member IDs and cannot decide governance',()=>{
 const state=scopedFixture(),page=projectReview(state,scope(state,'alice'),{projectId:'project1',weekStart:week},checked);
 const serialized=JSON.stringify(page);
 for(const hidden of ['HIDDEN_TASK_ID','HIDDEN_TASK_TITLE','bob','PRIVATE'])assert.ok(!serialized.includes(hidden),hidden);
 assert.equal(page.facts.total,2);assert.equal(page.project.ownerId,undefined);
 assert.equal(page.items.find(i=>i.sourceKind==='GOVERNANCE')?.canAct,false);
 const admin=projectReview(state,scope(state),{projectId:'project1',weekStart:week},checked);
 assert.equal(admin.facts.blocked,2);assert.equal(admin.items.find(i=>i.sourceKind==='GOVERNANCE')?.canAct,true);
 state.access!.teamMemberships[0].role='TEAM_PM';
 assert.equal(projectReview(state,scope(state,'alice'),{projectId:'project1',weekStart:week},checked).items.find(i=>i.sourceKind==='GOVERNANCE')?.canAct,false,'cross-Team project management remains restricted');
});

test('task facts, queues and exports use the selected assignee without changing project context',()=>{
 const state=scopedFixture(),actor=state.members.find(member=>member.id==='alice')!,actorScope=scope(state,actor.id);
 const historical={...member('charlie'),active:false,name:actor.name};
 state.members.push(historical);
 state.access!.teamMemberships.push({...state.access!.teamMemberships[0],id:'charlie-team',memberId:historical.id});
 state.tasks.push(task('other-review',historical.id,{projectId:'project1',workstream:'ws-teamA',status:'IN_REVIEW'}),
  task('other-done',historical.id,{projectId:'project1',workstream:'ws-teamA',status:'DONE'}));
 const selection={projectId:'project1',teamId:'teamA',weekStart:week};
 const all=projectReview(state,actorScope,selection,checked);
 assert.deepEqual(all.ownerOptions,[{id:'alice',name:'alice'},{id:'charlie',name:'alice'}]);
 assert.equal(all.facts.total,4);
 for(const ownerId of ['alice',historical.id]){
  const page=projectReview(state,actorScope,{...selection,ownerId},checked);
  assert.deepEqual(page.ownerOptions,all.ownerOptions);
  assert.deepEqual(page.weeklyHours,all.weeklyHours);
  assert.equal(page.weekStart,week);
  assert.deepEqual(page.items.filter(row=>row.sourceKind==='GOVERNANCE'),all.items.filter(row=>row.sourceKind==='GOVERNANCE'));
  assert.equal(page.facts.total,2);
  assert.equal(page.facts.done,ownerId===historical.id?1:0);
  assert.deepEqual(page.items.filter(row=>row.sourceKind==='TASK').map(row=>row.sourceId),[ownerId==='alice'?'blocked':'other-review']);
  assert.equal(page.facts.open+page.facts.done,page.facts.total);
  for(const [metric,filter] of [['open','queue=open'],['done','status=DONE'],['blocked','status=BLOCKED'],['overdue','queue=overdue'],['review','status=IN_REVIEW']] as const){
   const params=new URLSearchParams(filter);
   params.set('project',selection.projectId);params.set('team',selection.teamId);params.set('owner',ownerId);
   const queue=queryTasks(state,getWorkstreams(state),actor,normalizeTaskQuery(params),checked,actorScope);
   assert.equal(page.facts[metric],queue.total);
   if(metric==='open')assert.deepEqual(queue.items.map(task=>task.id),ownerId==='alice'?['blocked','due-today']:['other-review']);
   if(metric==='done')assert.deepEqual(queue.items.map(task=>task.id),ownerId==='alice'?[]:['other-done']);
  }
  const summary=projectReviewExportRows(page,'en')[0];
  assert.equal(summary.owner,'alice');assert.equal(summary.taskTotal,2);
 }
});

test('assignee choices never reveal an unreadable owner even on a readable task',()=>{
 const state=scopedFixture(),selection={projectId:'project1',teamId:'teamA',weekStart:week};
 const actor=scope(state,'alice');
 state.tasks.push(task('owner-redacted','bob',{projectId:'project1',workstream:'ws-teamA',status:'BLOCKED'}));
 const page=projectReview(state,actor,selection,checked);
 assert.deepEqual(page.ownerOptions,[{id:'alice',name:'alice'}]);
 assert.equal(page.items.find(row=>row.sourceId==='owner-redacted')?.ownerId,undefined);
 for(const ownerId of ['bob','unknown'])assert.throws(()=>projectReview(state,actor,{...selection,ownerId},checked),
  {status:403,message:'FORBIDDEN: Assignee unavailable for this review.'});
});

test('submitted ProjectPlan is separate from FTE allocation request and respects planning visibility',()=>{
 const state=scopedFixture();
 state.current!.push({id:'planning1',kind:'planning',entityId:'plan1',body:{document:{kind:'plan',id:'plan1',projectId:'project1',teamId:'teamA',workstream:'ws-teamA',title:'Submitted project plan',status:'SUBMITTED',createdBy:'pm',ownerId:'alice',createdAt:NOW,updatedAt:NOW,version:1}}});
 state.fte.planRequests.push({id:'request1',allocationId:'allocation1',memberId:'alice',taskId:'blocked',weekStart:week,currentHours:8,requestedHours:10,reason:'PRIVATE reason',status:'REQUESTED',requestedBy:'alice',requestedAt:NOW,decidedBy:'',decidedAt:'',decisionNote:'',version:1});
 const admin=projectReview(state,scope(state),{projectId:'project1',weekStart:week},checked);
 assert.equal(admin.items.find(i=>i.sourceId==='plan1')?.sourceKind,'PROJECT_PLAN');
 assert.equal(admin.items.find(i=>i.sourceId==='request1')?.sourceKind,'FTE');
 assert.equal(admin.items.find(i=>i.sourceId==='plan1')?.href,'/projects?section=plans&plan=plan1');
 const member=projectReview(state,scope(state,'alice'),{projectId:'project1',weekStart:week},checked);
 assert.equal(member.items.some(i=>i.sourceId==='plan1'),false);assert.ok(!JSON.stringify(admin).includes('PRIVATE reason'));
});

test('no entries differs from recorded zero and unavailable FTE preserves latest Task facts',()=>{
 const state=reviewFixture();state.fte.planAllocations=[];state.fte.actualEntries=[];
 const empty=projectReview(state,scope(state),{projectId:'project1',weekStart:week},checked);
 assert.equal(empty.weeklyHours?.planEntryCount,0);assert.equal(empty.sources.fte.status,'ready');
 state.fte.planAllocations=[{id:'zero',memberId:'alice',taskId:'blocked',weekStart:week,workType:'PROJECT',plannedHours:0,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW}];
 const zero=projectReview(state,scope(state),{projectId:'project1',weekStart:week},checked);
 assert.equal(zero.weeklyHours?.plannedHours,0);assert.equal(zero.weeklyHours?.planEntryCount,1);
 const partial=projectReview(state,scope(state),{projectId:'project1',weekStart:week},checked,{fteAvailable:false});
 assert.equal(partial.weeklyHours,null);assert.equal(partial.sources.fte.status,'unavailable');assert.equal(partial.facts.blocked,1);
});

test('query requires a real Monday and readable project/Team without leaking hidden identifiers',()=>{
 assert.throws(()=>normalizeProjectReviewQuery(new URLSearchParams('project=project1&weekStart=2026-09-15')),/VALIDATION/);
 assert.throws(()=>normalizeProjectReviewQuery(new URLSearchParams('project=project1&weekStart=2026-02-30')),/VALIDATION/);
 assert.throws(()=>normalizeProjectReviewQuery(new URLSearchParams('project=project1&weekStart=2026-09-14&private=secret')),/VALIDATION/);
 assert.throws(()=>normalizeProjectReviewQuery(new URLSearchParams('project=project1&project=project2&weekStart=2026-09-14')),/VALIDATION/);
 assert.throws(()=>normalizeProjectReviewQuery(new URLSearchParams('project=project1&weekStart=2026-09-14&owner=alice&owner=bob')),/VALIDATION/);
 assert.throws(()=>normalizeProjectReviewQuery(new URLSearchParams('project=project1&weekStart=2026-09-14&owner=%20alice')),/VALIDATION/);
 assert.deepEqual(normalizeProjectReviewQuery(new URLSearchParams('project=project1&weekStart=2026-09-14&team=teamA&owner=alice')),
  {projectId:'project1',weekStart:week,teamId:'teamA',ownerId:'alice'});
 const state=scopedFixture();state.access!.projectTeams=state.access!.projectTeams.filter(r=>r.teamId==='teamB');
 assert.throws(()=>projectReview(state,scope(state,'alice'),{projectId:'project1',weekStart:week},checked),error=>error instanceof DomainError&&error.status===404&&!error.message.includes('project1'));
 assert.throws(()=>projectReview(state,scope(state,'alice'),{projectId:'project1',weekStart:week,teamId:'teamB'},checked),error=>error instanceof DomainError&&[403,404].includes(error.status)&&!error.message.includes('teamB'));
});

test('archived/no-task projects and year-boundary weeks preserve facts without inventing capacity',()=>{
 const state=reviewFixture();state.tasks=[];state.projects[0].archived=true;
 const page=projectReview(state,scope(state),{projectId:'project1',weekStart:'2025-12-29'},checked);
 assert.equal(page.project.archived,true);assert.equal(page.facts.total,0);assert.equal(page.facts.progress,null);assert.equal(page.items.length,0);
 assert.equal(page.sources.fte.window?.to,'2026-01-04');assert.equal(page.weeklyHours?.actualEntryCount,0);
});

test('download rows whitelist permitted facts and use distinct latest-state/FTE windows in both languages',()=>{
 const state=scopedFixture(),page=projectReview(state,scope(state,'alice'),{projectId:'project1',weekStart:week},checked);
 const withPrivateNotes={...page,privateNotes:'PRIVATE injected'};
 for(const language of ['th','en'] as const){
  const rows=projectReviewExportRows(withPrivateNotes,language),serialized=JSON.stringify(rows);
  assert.ok(serialized.includes(week));assert.ok(serialized.includes(checked.toISOString()));assert.ok(!serialized.includes('PRIVATE'));assert.ok(!serialized.includes('HIDDEN_TASK_ID'));assert.ok(!serialized.includes('bob'));
  assert.ok(serialized.includes(language==='th'?'ข้อมูลล่าสุด':'Latest state'));
 }
});

test('download reports the scoped count of open tasks without a due date in English and Thai',()=>{
 const state=scopedFixture();
 const inScope={projectId:'project1',workstream:'ws-teamA',dueDate:''};
 const open=task('open-undated','alice',inScope);
 state.tasks.push(open,
  task('done-undated','alice',{...inScope,status:'DONE'}),
  task('cancelled-undated','alice',{...inScope,status:'CANCELLED'}),
  task('other-team-undated','bob',{...inScope,workstream:'ws-teamB'}),
  task('other-project-undated','alice',{...inScope,projectId:'other-project'}),
 );
 const actor=scope(state,'alice'),selection={projectId:'project1',teamId:'teamA',ownerId:'alice',weekStart:week};
 const withOpen=projectReview(state,actor,selection,checked);
 open.status='DONE';
 const withoutOpen=projectReview(state,actor,selection,checked);
 for(const [page,expected] of [[withOpen,1],[withoutOpen,0]] as const){
  assert.equal(page.facts.unscheduled,expected);
  for(const language of ['en','th'] as const){
   const [summary,...otherRows]=projectReviewExportRows(page,language);
   assert.equal(summary.source,'PM');
   assert.equal(summary.taskUnscheduled,expected);
   assert.ok(otherRows.every(row=>!Object.hasOwn(row,'taskUnscheduled')));
  }
 }
});

test('Connected Outcomes require both readable targets and KPI Teams and copy only permitted names',()=>{
 const state=scopedFixture();
 state.outcomeLinks=[
  {id:'visible-link',kpiId:1,targetKind:'project',targetId:'project1',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW},
  {id:'hidden-kpi-link',kpiId:2,targetKind:'project',targetId:'project1',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW},
  {id:'hidden-task-link',kpiId:3,targetKind:'task',targetId:'HIDDEN_TASK_ID',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW}
 ];
 const kpis=[{id:1,name:'Visible KPI',team:'Team A',team_id:'teamA',workstream_id:null,comments:'PRIVATE KPI notes'}, {id:2,name:'HIDDEN KPI',team:'Team B',team_id:'teamB',workstream_id:null},{id:3,name:'HIDDEN target KPI',team:'Team A',team_id:'teamA',workstream_id:null}];
 const page=projectReview(state,scope(state,'alice'),{projectId:'project1',weekStart:week},checked,{kpis});
 assert.deepEqual(page.outcomes,[{id:1,title:'Visible KPI',href:'/kpi?kpi=1'}]);
 assert.equal(page.sources.outcomes.status,'ready');assert.ok(!JSON.stringify(page).includes('PRIVATE'));assert.ok(!JSON.stringify(page).includes('HIDDEN'));
});

test('partial downloads retain every source status and its check time without unavailable numeric zero',()=>{
 const state=reviewFixture(),page=projectReview(state,scope(state),{projectId:'project1',weekStart:week},checked,{fteAvailable:false,kpiCheckedAt:'2026-10-04T17:31:00.000Z'});
 const rows=projectReviewExportRows(page,'en');
 const fte=rows.find(row=>row.source==='FTE')!,kpi=rows.find(row=>row.source==='KPI_SOURCE')!;
 assert.equal(fte.plannedHours,'');assert.equal(fte.actualHours,'');assert.equal(fte.sourceStatus,'unavailable');
 assert.ok(kpi);assert.equal(kpi.sourceStatus,'unavailable');assert.equal(kpi.sourceCheckedAt,'2026-10-04T17:31:00.000Z');
});
