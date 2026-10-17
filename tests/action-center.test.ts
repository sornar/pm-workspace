import test from 'node:test';
import assert from 'node:assert/strict';
import {actionCenter} from '../src/domain/action-center.ts';
import type {CurrentRecord,State} from '../src/domain/model.ts';
import {fixture,member,task} from './fixtures.ts';

const NOW='2026-09-19T01:00:00.000Z';
const WEEK='2026-09-14';

function scheduleRecord(taskId:string):CurrentRecord {
 return {
  id:'schedule:'+taskId,
  kind:'schedule',
  entityId:taskId,
  body:{
   id:taskId,
   document:{
    kind:'task_schedule',taskId,version:1,firstInProgressDate:'2026-09-10',
    dueChanges:[{id:'due-1',fromDueDate:'2026-09-15',toDueDate:'2026-09-22',reasonCategory:'SCOPE_CHANGE',reasonDetail:'Scope expanded',status:'REQUESTED',requestedBy:'alice',requestedAt:'2026-09-17T01:00:00.000Z',decidedBy:'',decidedAt:'',decisionNote:'',version:1}],
    deliveries:[]
   }
  }
 };
}

function pmFixture():State {
 const state=fixture();
 state.tasks=[
  task('blocked','alice',{title:'Blocked delivery',status:'BLOCKED',dueDate:'2026-09-10'}),
  task('review','bob',{title:'Needs review',status:'IN_REVIEW',requiresReview:true,dueDate:'2026-09-11'}),
  task('overdue','alice',{title:'Late task',status:'IN_PROGRESS',dueDate:'2026-09-12'})
 ];
 state.current=[
  scheduleRecord('review'),
  {id:'governance:gov-1',kind:'governance',entityId:'gov-1',body:{id:'gov-1',kind:'DECISION',projectId:'',title:'Choose rollout',ownerId:'pm',description:'',mitigation:'',likelihood:1,impact:1,dueDate:'2026-09-30',status:'OPEN',version:1,createdBy:'pm',createdAt:'2026-09-15T01:00:00.000Z',updatedAt:'2026-09-15T01:00:00.000Z',outcome:'PROPOSED',rationale:'',decidedBy:'',decidedAt:''}},
  {id:'registration:bob',kind:'registration',entityId:'bob',body:{status:'pending'}}
 ];
 state.fte.capacityRequests.push({id:'cap-1',memberId:'alice',weekStart:WEEK,currentCapacityHours:40,requestedCapacityHours:32,reasonCategory:'LEAVE',reasonDetail:'Leave',status:'REQUESTED',requestedBy:'alice',requestedAt:'2026-09-16T01:00:00.000Z',decidedBy:'',decidedAt:'',decisionNote:'',version:1});
 state.fte.planRequests.push({id:'plan-1',allocationId:'alloc-1',memberId:'alice',taskId:'blocked',weekStart:WEEK,currentHours:8,requestedHours:12,reason:'More work',status:'REQUESTED',requestedBy:'alice',requestedAt:'2026-09-16T02:00:00.000Z',decidedBy:'',decidedAt:'',decisionNote:'',version:1});
 state.fte.weekSheets.push({memberId:'alice',weekStart:WEEK,status:'READY_FOR_PM',version:1,submittedAt:'2026-09-18T01:00:00.000Z',closedAt:'',closedBy:''});
 state.fte.ownerReviews.push({id:'review-returned',memberId:'alice',weekStart:WEEK,taskId:'blocked',ownerId:'alice',status:'RETURNED',reviewedSubmissionVersion:1,reviewedActualHash:'hash',comment:'Fix detail',decidedAt:'2026-09-18T02:00:00.000Z',version:1});
 return state;
}

test('PM action center derives review, due-change, FTE, governance, signup and task attention actions without task duplicates',()=>{
 const state=pmFixture(),pm=state.members.find(m=>m.id==='pm')!;
 const page=actionCenter(state,pm,NOW,{limit:100});
 assert.equal(page.items.filter(x=>x.taskId==='blocked'&&['TASK_BLOCKED','TASK_OVERDUE'].includes(x.kind)).length,1);
 for(const kind of ['TASK_REVIEW','DUE_CHANGE_REVIEW','FTE_CAPACITY_REQUEST','FTE_PLAN_REQUEST','FTE_OWNER_REVIEW','FTE_WEEK_CLOSE','GOVERNANCE_DECISION','SIGNUP_REVIEW'] as const)assert.ok(page.items.some(x=>x.kind===kind),kind);
 assert.ok(page.items.find(x=>x.kind==='DUE_CHANGE_REVIEW')?.href.includes('task=review'));
 assert.ok(page.items.find(x=>x.kind==='FTE_WEEK_CLOSE')?.href.includes('week=2026-09-14'));
});

test('member sees only own task attention and FTE actions they can act on',()=>{
 const state=pmFixture();
 state.tasks.push(task('bob-late','bob',{status:'IN_PROGRESS',dueDate:'2026-09-10'}));
 state.fte.planRequests.push({id:'plan-owner-action',allocationId:'alloc-2',memberId:'bob',taskId:'blocked',weekStart:WEEK,currentHours:4,requestedHours:6,reason:'Need owner approval',status:'REQUESTED',requestedBy:'bob',requestedAt:'2026-09-18T03:00:00.000Z',decidedBy:'',decidedAt:'',decisionNote:'',version:1});
 state.fte.ownerReviews.push({id:'owner-pending',memberId:'bob',weekStart:WEEK,taskId:'blocked',ownerId:'alice',status:'PENDING',reviewedSubmissionVersion:1,reviewedActualHash:'hash-2',comment:'',decidedAt:'',version:1});
 const alice=state.members.find(m=>m.id==='alice')!,page=actionCenter(state,alice,NOW,{limit:100});
 assert.ok(page.items.every(x=>x.kind!=='SIGNUP_REVIEW'&&x.kind!=='GOVERNANCE_DECISION'&&x.kind!=='TASK_REVIEW'));
 assert.ok(page.items.filter(x=>x.kind==='TASK_OVERDUE'||x.kind==='TASK_BLOCKED').every(x=>x.ownerId==='alice'));
 assert.ok(page.items.some(x=>x.kind==='FTE_PLAN_REQUEST'&&x.entityId==='plan-owner-action'));
 assert.ok(page.items.some(x=>x.kind==='FTE_OWNER_REVIEW'&&x.entityId==='owner-pending'));
 assert.equal(page.items.some(x=>x.entityId==='review-returned'),false);
});

test('actions sort deterministically, category counts precede filtering, and cursor pages do not overlap',()=>{
 const state=pmFixture();
 state.tasks.push(task('old-blocked','alice',{status:'BLOCKED',dueDate:'2026-09-01'}),task('newer-overdue','alice',{status:'IN_PROGRESS',dueDate:'2026-09-18'}));
 const pm=state.members[0],first=actionCenter(state,pm,NOW,{limit:2}),second=actionCenter(state,pm,NOW,{limit:2,cursor:first.nextCursor!});
 assert.equal(new Set([...first.items,...second.items].map(x=>x.id)).size,first.items.length+second.items.length);
 assert.equal(first.counts.all,first.counts.task+first.counts.fte+first.counts.governance+first.counts.access);
 assert.equal(first.items[0].taskId,'old-blocked');
 const taskOnly=actionCenter(state,pm,NOW,{category:'task',limit:100});
 assert.equal(taskOnly.counts.all,first.counts.all);
 assert.ok(taskOnly.items.every(item=>item.category==='task'));
 assert.throws(()=>actionCenter(state,pm,NOW,{limit:2,cursor:'action:not-present'}),/VALIDATION/);
});

test('stable IDs are identical across repeated projections while source actions remain open',()=>{
 const state=pmFixture(),pm=state.members[0];
 assert.deepEqual(actionCenter(structuredClone(state),pm,NOW,{limit:100}).items.map(x=>x.id),actionCenter(state,pm,NOW,{limit:100}).items.map(x=>x.id));
});

test('member never receives signup review actions',()=>{
 const state=pmFixture();state.members.push(member('pending-user'));state.current!.push({id:'registration:pending-user',kind:'registration',entityId:'pending-user',body:{status:'pending'}});
 const alice=state.members.find(m=>m.id==='alice')!;
 assert.equal(actionCenter(state,alice,NOW,{limit:100}).items.some(row=>row.kind==='SIGNUP_REVIEW'),false);
});

test('blocked source deprovision is an access action for Workspace Admin only',()=>{
 const state=pmFixture();state.access={workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[{id:'tm-alice',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 state.provisioning={mode:'SCIM',version:2,updatedAt:NOW,updatedBy:'pm',assignments:[],deprovisions:[{id:'dep-alice',memberId:'alice',source:'SCIM',desiredActive:false,status:'BLOCKED',blockers:[{kind:'TASK',id:'blocked'}],version:1,createdAt:'2026-09-18T01:00:00.000Z',updatedAt:'2026-09-18T01:00:00.000Z'}],scimTokenHashes:[],users:[],groupMappings:[]};
 const pm=state.members.find(row=>row.id==='pm')!,alice=state.members.find(row=>row.id==='alice')!;
 const adminAction=actionCenter(state,pm,NOW,{limit:100}).items.find(row=>row.kind==='PROVISIONING_DEPROVISION_BLOCKED');
 assert.equal(adminAction?.entityId,'dep-alice');assert.equal(adminAction?.category,'access');assert.match(adminAction?.href??'',/settings/);
 assert.equal(actionCenter(state,alice,NOW,{limit:100}).items.some(row=>row.kind==='PROVISIONING_DEPROVISION_BLOCKED'),false);
});
