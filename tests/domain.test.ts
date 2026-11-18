import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand } from '../src/domain/engine.ts';
import {getUserPreferences} from '../src/domain/preferences.ts';
import { bangkokDate, isOverdue, isUpcoming, projectProgress } from '../src/domain/selectors.ts';
import { fixture, task, envelope, NOW } from './fixtures.ts';
const apply = (actor: string, command: Parameters<typeof envelope>[0], state = fixture()) => applyCommand(state, actor, envelope(command), NOW);
const withActual=(state=fixture(),taskId='task1',memberId='alice')=>apply(memberId,{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId,workDate:NOW.slice(0,10),workType:'BAU',taskId,entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:''},state).state;

test('member creates a self-assigned operational task with review off', () => {
 const {state,result} = apply('alice', {type:'CREATE_TASK', fields:{title:'New SKU', workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8}});
 const t = state.tasks.find(x=>x.id===result.id)!;
 assert.equal(t.ownerId,'alice'); assert.equal(t.projectId,''); assert.equal(t.requiresReview,false); assert.equal(t.version,1);
});
test('member cannot assign another owner at creation', () => assert.throws(()=>apply('alice',{type:'CREATE_TASK',fields:{title:'x',workstream:'ORDERING',ownerId:'bob',workType:'BAU',estimatedHours:8}}), /FORBIDDEN/));
test('member cannot edit someone else task or reassign their own', () => {
 assert.throws(()=>apply('alice',{type:'UPDATE_TASK',id:'task2',version:1,patch:{title:'Hijack'}}),/FORBIDDEN/);
 assert.throws(()=>apply('alice',{type:'UPDATE_TASK',id:'task1',version:1,patch:{ownerId:'bob'}}),/FORBIDDEN/);
});
test('member cannot change review requirements or smuggle status in patch', () => {
 assert.throws(()=>apply('alice',{type:'UPDATE_TASK',id:'task1',version:1,patch:{requiresReview:true}}),/FORBIDDEN/);
 const malformed = {type:'UPDATE_TASK',id:'task1',version:1,patch:{status:'DONE'}};
 assert.throws(()=>apply('pm', malformed as never), /VALIDATION/);
});
test('review-required task cannot go straight to Done even for PM', () => {
 const s=fixture();s.tasks[0].requiresReview=true;
 for (const actor of ['alice','pm']) assert.throws(()=>apply(actor,{type:'TRANSITION_TASK',id:'task1',version:1,status:'DONE'},s), /REVIEW_REQUIRED/);
});
test('owner submits required task; member cannot approve; PM approves', () => {
 const s=withActual();s.tasks[0].requiresReview=true;
 const a=apply('alice',{type:'TRANSITION_TASK',id:'task1',version:1,status:'IN_REVIEW'},s);
 assert.throws(()=>apply('alice',{type:'APPROVE_TASK',id:'task1',version:2},a.state),/FORBIDDEN/);
 const b=apply('pm',{type:'APPROVE_TASK',id:'task1',version:2},a.state);
 assert.equal(b.state.tasks[0].status,'DONE');assert.equal(b.state.tasks[1].status,'NOT_STARTED');assert.equal(b.state.activity.at(-1)?.actorId,'pm');
});
test('return requires feedback and appends review note', () => {
 const s=fixture();Object.assign(s.tasks[0],{requiresReview:true,status:'IN_REVIEW'});
 assert.throws(()=>apply('pm',{type:'RETURN_TASK',id:'task1',version:1,feedback:' '},s),/VALIDATION/);
 const {state}=apply('pm',{type:'RETURN_TASK',id:'task1',version:1,feedback:'Please check code'},s);
 assert.equal(state.tasks[0].status,'IN_PROGRESS');assert.equal(state.updates[0].kind,'REVIEW');assert.equal(state.updates[0].message,'Please check code');
});
test('owner completes task without review; nonrequired task cannot be submitted', () => {
 assert.equal(apply('alice',{type:'TRANSITION_TASK',id:'task1',version:1,status:'DONE'},withActual()).state.tasks[0].status,'DONE');
 assert.throws(()=>apply('alice',{type:'TRANSITION_TASK',id:'task1',version:1,status:'IN_REVIEW'}),/REVIEW_NOT_REQUIRED/);
});
test('PM enabling review for Done reopens to In Review', () => {
 const s=fixture();s.tasks[0].status='DONE';
 assert.equal(apply('pm',{type:'UPDATE_TASK',id:'task1',version:1,patch:{requiresReview:true}},s).state.tasks[0].status,'IN_REVIEW');
});
test('completed task content cannot change until reopened', () => {
 const s=fixture();s.tasks[0].status='DONE';
 assert.throws(()=>apply('alice',{type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Changed'}},s),/REOPEN_REQUIRED/);
});
test('separate linked tasks remain independent and cannot link to self', () => {
 const a=apply('alice',{type:'SET_LINKS',id:'task1',version:1,taskIds:['task2']});
 assert.equal(a.state.links.filter(x=>x.active).length,1);
 const b=apply('alice',{type:'TRANSITION_TASK',id:'task1',version:1,status:'DONE'},withActual(a.state));
 assert.equal(b.state.tasks[1].status,'NOT_STARTED');assert.equal(b.state.tasks[1].version,1);
 assert.throws(()=>apply('alice',{type:'SET_LINKS',id:'task1',version:1,taskIds:['task1']}),/VALIDATION/);
});
test('unlink uses tombstone and never mutates other task status', () => {
 const a=apply('alice',{type:'SET_LINKS',id:'task1',version:1,taskIds:['task2']});
 const b=apply('alice',{type:'SET_LINKS',id:'task1',version:1,taskIds:[],expectedTaskIds:['task2']},a.state);
 assert.equal(b.state.links.length,1);assert.equal(b.state.links[0].active,false);
});
test('stale version fails without changing input', () => {
 const s=fixture(),before=structuredClone(s);
 assert.throws(()=>apply('alice',{type:'UPDATE_TASK',id:'task1',version:0,patch:{title:'stale'}},s),/CONFLICT/);
 assert.deepEqual(s,before);
});
test('repeated create is idempotent; request ID reuse with new payload fails', () => {
 const e=envelope({type:'CREATE_TASK',fields:{title:'One only',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'same-request');
 const a=applyCommand(fixture(),'alice',e,NOW),b=applyCommand(a.state,'alice',e,NOW);
 assert.equal(b.state.tasks.length,3);assert.equal(b.state.activity.length,1);assert.deepEqual(b.result,a.result);
 assert.throws(()=>applyCommand(a.state,'alice',{...e,command:{type:'CREATE_TASK',fields:{title:'Another',workstream:'ORDERING',workType:'BAU',estimatedHours:8}}},NOW),/IDEMPOTENCY_CONFLICT/);
});
test('SAVE_VIEW uses normal command idempotency and optimistic document version',()=>{
 const state=fixture();
 const request=envelope({type:'SAVE_VIEW',documentVersion:0,name:'Overdue',surface:'tasks',params:{queue:'overdue'}},'view-req');
 const first=applyCommand(state,'alice',request,NOW);
 const replay=applyCommand(first.state,'alice',request,NOW);
 assert.deepEqual(replay.result,first.result);
 assert.equal(getUserPreferences(replay.state,'alice').savedViews.length,1);
 assert.equal(first.state.activity.at(-1)?.action,'SAVE_VIEW');
 assert.throws(()=>applyCommand(first.state,'alice',envelope({type:'SAVE_VIEW',documentVersion:0,name:'Another',surface:'tasks',params:{}},'view-req'),NOW),/IDEMPOTENCY_CONFLICT/);
});
test('only PM manages projects; archive does not complete child tasks', () => {
 const cmd={type:'CREATE_PROJECT' as const,fields:{title:'Cleanup',ownerId:'pm'}};
 assert.throws(()=>apply('alice',cmd),/FORBIDDEN/);
 const a=apply('pm',cmd);const p=a.state.projects[0];
 const b=apply('pm',{type:'ARCHIVE_PROJECT',id:p.id,version:1,archived:true},a.state);
 assert.equal(b.state.projects[0].archived,true);assert.equal(b.state.tasks[0].status,'NOT_STARTED');
});
test('invalid dates and reversed project dates fail', () => {
 assert.throws(()=>apply('alice',{type:'CREATE_TASK',fields:{title:'x',workstream:'ORDERING',workType:'BAU',estimatedHours:8,dueDate:'2026-02-30'}}),/VALIDATION/);
 assert.throws(()=>apply('pm',{type:'CREATE_PROJECT',fields:{title:'x',ownerId:'pm',startDate:'2026-10-01',dueDate:'2026-09-01'}}),/VALIDATION/);
});
test('disabled users denied and inactive owners cannot receive new work', () => {
 const s=fixture();s.members[1].active=false;
 assert.throws(()=>apply('alice',{type:'ADD_UPDATE',id:'task1',kind:'PROGRESS',message:'x'},s),/FORBIDDEN/);
 assert.throws(()=>apply('pm',{type:'CREATE_TASK',fields:{title:'x',workstream:'ORDERING',ownerId:'alice',workType:'BAU',estimatedHours:8}},s),/VALIDATION/);
});
test('member cannot administer membership; last active PM protected', () => {
 assert.throws(()=>apply('alice',{type:'INVITE_MEMBER',name:'x',email:'x@gmail.com',role:'PM'}),/FORBIDDEN/);
 assert.throws(()=>apply('pm',{type:'UPDATE_MEMBER',id:'pm',version:1,active:false}),/LAST_PM/);
 assert.throws(()=>apply('pm',{type:'UPDATE_MEMBER',id:'pm',version:1,role:'MEMBER'}),/LAST_PM/);
});
test('invites are normalized and duplicate emails rejected', () => {
 const a=apply('pm',{type:'INVITE_MEMBER',name:'New',email:'NEW@GMAIL.COM',role:'MEMBER'});
 assert.equal(a.state.members.at(-1)?.email,'new@gmail.com');assert.equal(a.state.members.at(-1)?.googleSub,'');
 assert.throws(()=>apply('pm',{type:'INVITE_MEMBER',name:'Dup',email:'Alice@gmail.com',role:'MEMBER'}),/DUPLICATE/);
});
test('progress note by owner is recorded, others denied', () => {
 const a=apply('alice',{type:'ADD_UPDATE',id:'task1',kind:'BLOCKER',message:'Waiting for source file'});
 assert.equal(a.state.updates[0].authorId,'alice');assert.equal(a.state.tasks[0].status,'NOT_STARTED');
 assert.throws(()=>apply('bob',{type:'ADD_UPDATE',id:'task1',kind:'PROGRESS',message:'x'}),/FORBIDDEN/);
});
test('Bangkok end-of-day overdue boundary; Done and Cancelled excluded', () => {
 const t=task('x','alice',{dueDate:'2026-09-12'});
 assert.equal(bangkokDate(new Date('2026-09-12T17:00:00Z')),'2026-09-13');
 assert.equal(isOverdue(t,new Date('2026-09-12T16:59:59Z')),false);
 assert.equal(isOverdue(t,new Date('2026-09-12T17:00:00Z')),true);
 assert.equal(isOverdue({...t,status:'DONE'},new Date('2026-09-14T00:00:00Z')),false);
 assert.equal(isOverdue({...t,status:'CANCELLED'},new Date('2026-09-14T00:00:00Z')),false);
});
test('upcoming includes today to +7 Bangkok dates, not overdue or +8', () => {
 const n=new Date(NOW);
 assert.equal(isUpcoming(task('x','alice',{dueDate:'2026-09-12'}),n),true);
 assert.equal(isUpcoming(task('x','alice',{dueDate:'2026-09-19'}),n),true);
 assert.equal(isUpcoming(task('x','alice',{dueDate:'2026-09-20'}),n),false);
 assert.equal(isUpcoming(task('x','alice',{dueDate:'2026-09-11'}),n),false);
});
test('progress excludes cancelled and shows no active tasks for zero denominator', () => {
 assert.equal(projectProgress([]),null);assert.equal(projectProgress([task('x','alice',{status:'CANCELLED'})]),null);
 assert.equal(projectProgress([task('x','alice',{status:'DONE'}),task('y'),task('z','alice',{status:'CANCELLED'})]),50);
});
test('audit snapshots stay immutable after later edits', () => {
 const a=apply('alice',{type:'CREATE_TASK',fields:{title:'Original',workstream:'ORDERING',workType:'BAU',estimatedHours:8}});
 const b=apply('alice',{type:'UPDATE_TASK',id:a.result.id,version:1,patch:{title:'Edited'}},a.state);
 assert.equal((b.state.activity[0].changes.created as {title:string}).title,'Original');
});
test('out-of-range month is a validation error, not an uncaught date exception',()=>{
 assert.throws(()=>apply('alice',{type:'CREATE_TASK',fields:{title:'x',workstream:'ORDERING',workType:'BAU',estimatedHours:8,dueDate:'2026-99-99'}}),/VALIDATION/);
});
