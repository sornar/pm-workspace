import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,task} from './fixtures.ts';
import {materializeCurrent,setCurrent} from '../src/domain/current-state.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {applyPreferenceCommand,getUserPreferences,sanitizeViewParams} from '../src/domain/preferences.ts';
import {actionCenter} from '../src/domain/action-center.ts';
import type {TaskScheduleDocument} from '../src/domain/task-schedule-model.ts';

const NOW='2026-09-19T01:00:00.000Z';

test('obsolete saved-view parameters do not break workspace reads and disappear on the next save',()=>{
 const state=materializeCurrent(fixture());
 const document={kind:'user_preferences',version:1,savedViews:[{id:'view_old',name:'Old view',surface:'tasks',params:{queue:'overdue',obsoleteFilter:'retired',status:'RETIRED',from:'2026-02-30'},createdAt:NOW,updatedAt:NOW}]};
 setCurrent(state,'preferences','alice',{document});
 assert.doesNotThrow(()=>validateState(state));
 const read=getUserPreferences(state,'alice');
 assert.deepEqual(read.savedViews[0].params,{queue:'overdue'});
 assert.equal(document.savedViews[0].params.obsoleteFilter,'retired','a read must not mutate stored state');
 const actor=state.members.find(member=>member.id==='alice')!;
 applyPreferenceCommand(state,actor,{type:'SAVE_VIEW',documentVersion:1,id:'view_old',name:'Current view',surface:'tasks',params:read.savedViews[0].params},NOW);
 const stored=state.current!.find(row=>row.kind==='preferences')!.body.document as typeof document;
 assert.deepEqual(stored.savedViews[0].params,{queue:'overdue'});
 assert.equal(stored.version,2);
});

test('saved-view date sanitization accepts real calendar dates only',()=>{
 for(const value of ['2026-02-30','2026-13-01','2026-02-29','2026-00-01']){
  assert.deepEqual(sanitizeViewParams('tasks',{from:value}),{},value);
 }
 assert.deepEqual(sanitizeViewParams('tasks',{from:'2028-02-29',to:'2028-03-01'}),{from:'2028-02-29',to:'2028-03-01'});
});

test('a returned delivery creates an own-member rework action even before its due date',()=>{
 const state=materializeCurrent(fixture());
 state.tasks=[task('rework','alice',{title:'Returned delivery',status:'IN_PROGRESS',requiresReview:true,dueDate:'2026-10-01'})];
 const document:TaskScheduleDocument={kind:'task_schedule',taskId:'rework',version:1,firstInProgressDate:'2026-09-15',dueChanges:[],deliveries:[{
  id:'delivery-1',sequence:1,plannedStartDate:'2026-09-14',dueDate:'2026-10-01',workStartedDate:'2026-09-15',workStartedSource:'STATUS_TRANSITION',workFinishedDate:'2026-09-16',submittedAt:'2026-09-16T02:00:00.000Z',submittedBy:'alice',reviewRequired:true,status:'RETURNED',returnedAt:'2026-09-17T02:00:00.000Z',closedAt:'',closedBy:''
 }]};
 setCurrent(state,'schedule','rework',{id:'rework',document});
 const alice=state.members.find(member=>member.id==='alice')!,bob=state.members.find(member=>member.id==='bob')!;
 const rows=actionCenter(state,alice,NOW,{limit:100}).items;
 assert.equal(rows.length,1);
 assert.equal(rows[0].kind,'TASK_REWORK');
 assert.equal(rows[0].createdAt,'2026-09-17T02:00:00.000Z');
 assert.equal(rows[0].href,'/tasks?task=rework');
 assert.equal(actionCenter(state,bob,NOW,{limit:100}).items.length,0);
 state.tasks[0].status='IN_REVIEW';
 assert.equal(actionCenter(state,alice,NOW,{limit:100}).items.length,0,'resubmitted work is waiting for PM, not member attention');
});
