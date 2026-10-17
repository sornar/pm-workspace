import test from 'node:test';
import assert from 'node:assert/strict';
import * as selectors from '../src/domain/selectors.ts';
import {task} from './fixtures.ts';

const NOW=new Date('2026-10-04T17:30:00.000Z'); // 5 October in Bangkok

test('project tracking counts only this project and excludes cancelled work from completion',()=>{
 const rows=[task('done','alice',{projectId:'p',status:'DONE'}),task('cancelled','bob',{projectId:'p',status:'CANCELLED'}),task('blocked','alice',{projectId:'p',status:'BLOCKED',dueDate:'2026-10-04'}),task('review','bob',{projectId:'p',status:'IN_REVIEW',dueDate:'2026-10-05'}),task('other','bob',{projectId:'other',status:'BLOCKED'})];
 const view=selectors.projectTracking('p',rows,NOW);
 assert.deepEqual({total:view.total,done:view.done,open:view.open,blocked:view.blocked,overdue:view.overdue,review:view.review,progress:view.progress},{total:3,done:1,open:2,blocked:1,overdue:1,review:1,progress:33});
 assert.equal(view.nextTask?.id,'review');
});

test('next task deadline uses open dated work from today onward with stable ordering',()=>{
 const rows=[task('late','alice',{projectId:'p',dueDate:'2026-10-04'}),task('z','bob',{projectId:'p',dueDate:'2026-10-05'}),task('a','alice',{projectId:'p',dueDate:'2026-10-05'}),task('done','alice',{projectId:'p',status:'DONE',dueDate:'2026-10-05'}),task('later','alice',{projectId:'p',dueDate:'2026-10-08'}),task('undated','alice',{projectId:'p',dueDate:''})];
 const view=selectors.projectTracking('p',rows,NOW);
 assert.equal(view.nextTask?.id,'a');
 assert.equal(view.unscheduled,1);
 assert.equal(view.overdue,1);
});

test('no tasks, cancelled-only work and overdue-only work never manufacture progress or future milestones',()=>{
 assert.equal(selectors.projectTracking('p',[],NOW).progress,null);
 assert.equal(selectors.projectTracking('p',[task('c','alice',{projectId:'p',status:'CANCELLED'})],NOW).total,0);
 const late=selectors.projectTracking('p',[task('late','alice',{projectId:'p',dueDate:'2026-10-04'})],NOW);
 assert.equal(late.nextTask,null);
 assert.equal(late.open,1);
});
