import test from 'node:test';
import assert from 'node:assert/strict';
import {actorScope} from '../src/domain/access.ts';
import {taskDetailView} from '../src/domain/task-detail-view.ts';
import {taskScheduleView} from '../src/domain/task-schedule.ts';
import {DomainError} from '../src/domain/validation.ts';
import {projectReviewFixture} from './support/project-review-fixture.ts';
const now=new Date('2026-10-05T03:00:00.000Z');
const denied=(error:unknown)=>error instanceof DomainError&&error.status===404;

test('task detail includes permitted related summaries and never hidden task relationships',()=>{
 const state=projectReviewFixture(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor);
 state.links=[{id:'visible-link',sourceId:'blocked',targetId:'review',active:true,createdAt:now.toISOString()},{id:'hidden-link',sourceId:'blocked',targetId:'hidden-task',active:true,createdAt:now.toISOString()}];
 state.current!.push({id:'hierarchy:blocked',kind:'hierarchy',entityId:'blocked',body:{parentId:'hidden-task'}},{id:'hierarchy:undated',kind:'hierarchy',entityId:'undated',body:{parentId:'blocked'}});
 const before=structuredClone(state),page=taskDetailView(state,scope,'blocked',now);
 assert.equal(page.task.id,'blocked');assert.equal(page.task.description,'PRIVATE task description');
 assert.equal(page.parent,null);assert.equal(page.task.parentTaskId,undefined);
 assert.deepEqual(page.related.map(row=>row.id),['review']);assert.deepEqual(page.children.map(row=>row.id),['undated']);
 assert.equal(JSON.stringify(page).includes('hidden-task'),false);assert.equal(JSON.stringify(page).includes('HIDDEN'),false);
 assert.equal('description' in page.related[0],false);assert.deepEqual(state,before);
});

test('task detail does not grant raw supporter Actual notes or unrelated catalogs',()=>{
 const state=projectReviewFixture(),actor=state.members.find(row=>row.id==='alice')!;
 const page=taskDetailView(state,actorScope(state.access,actor),'blocked',now);
 assert.equal(JSON.stringify(page).includes('PRIVATE actual note'),false);
 assert.equal(JSON.stringify(page).includes('PRIVATE plan reason'),false);
 assert.equal(JSON.stringify(page).includes('PRIVATE project narrative'),false);
 assert.equal('fte' in page,false);assert.equal('tasks' in page,false);
 assert.ok(page.members.every(row=>Object.keys(row).every(key=>['id','name','active'].includes(key))));
 assert.equal(page.project?.id,'cross');assert.equal(page.checkedAt,now.toISOString());
});

test('task detail retains exact schedule facts and recorded task updates',()=>{
 const state=projectReviewFixture(),actor=state.members.find(row=>row.id==='alice')!;
 state.updates=[{id:'update-visible',taskId:'blocked',authorId:actor.id,kind:'BLOCKER',message:'Recorded blocker',createdAt:now.toISOString()},{id:'update-hidden',taskId:'hidden-task',authorId:'bob',kind:'BLOCKER',message:'HIDDEN UPDATE',createdAt:now.toISOString()}];
 const page=taskDetailView(state,actorScope(state.access,actor),'blocked',now);
 assert.deepEqual(page.schedule,taskScheduleView(state,'blocked'));
 assert.deepEqual(page.updates.map(row=>row.message),['Recorded blocker']);
 assert.equal(JSON.stringify(page).includes('HIDDEN UPDATE'),false);
});

test('task detail reports current capabilities for Admin, Team PM, owner and read-only member',()=>{
 const state=projectReviewFixture();
 for(const [id,manage,edit] of [['pm',true,true],['charlie',true,true],['alice',false,true],['frank',false,false]] as const){
  const actor=state.members.find(row=>row.id===id)!,page=taskDetailView(state,actorScope(state.access,actor),'blocked',now);
  assert.equal(page.capabilities.manage,manage,id);assert.equal(page.capabilities.edit,edit,id);
 }
});

test('task detail history is bounded per readable task, not erased by unrelated recent activity',()=>{
 const state=projectReviewFixture(),actor=state.members.find(row=>row.id==='alice')!;
 const event=(id:string,entityId:string,at:number)=>({id,actorId:actor.id,action:'ADD_UPDATE',entityId,detail:'Recorded change',createdAt:new Date(now.getTime()+at*1000).toISOString(),requestId:id,requestHash:id,result:{id:entityId,version:1},changes:{}});
 state.activity=[...Array.from({length:25},(_,i)=>event('target-'+i,'blocked',i)),...Array.from({length:120},(_,i)=>event('other-'+i,'review',i+100))];
 const result=taskDetailView(state,actorScope(state.access,actor),'blocked',now);
 assert.deepEqual(result.recentActivity.map(row=>row.id),Array.from({length:20},(_,i)=>'target-'+(i+5)));
});

test('task detail denies revoked or missing targets even when an old Admin scope is supplied',()=>{
 const state=projectReviewFixture(),actor=state.members.find(row=>row.id==='pm')!,oldScope=actorScope(state.access,actor);
 state.access!.workspaceRoles[0].role='USER';
 state.access!.teamMemberships.push({...state.access!.teamMemberships[0],id:'tm-demoted',memberId:actor.id});
 assert.throws(()=>taskDetailView(state,oldScope,'hidden-task',now),denied);
 assert.throws(()=>taskDetailView(state,oldScope,'missing',now),denied);
 assert.equal(taskDetailView(state,oldScope,'blocked',now).capabilities.manage,false);
 actor.active=false;
 assert.throws(()=>taskDetailView(state,oldScope,'blocked',now),(error:unknown)=>error instanceof DomainError&&error.status===403);
});
