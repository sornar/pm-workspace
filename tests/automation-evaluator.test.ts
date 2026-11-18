import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateAutomation} from '../src/domain/automation-evaluator.ts';
import {fixture,member,task} from './fixtures.ts';
import type {AutomationRule} from '../src/domain/automation-model.ts';

const NOW='2026-09-19T03:00:00.000Z'; // 10:00 Asia/Bangkok
const rule=(id:string,condition:AutomationRule['condition']):AutomationRule=>({id,teamId:null,name:id,enabled:true,condition,effects:[{type:'IN_APP',audience:'OWNER'}],version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null});

test('TASK_DUE_IN uses Bangkok calendar boundaries and excludes closed tasks',()=>{
 const state=fixture();
 state.tasks=[
  task('today','alice',{dueDate:'2026-09-19'}),
  task('edge','alice',{dueDate:'2026-09-21'}),
  task('outside','alice',{dueDate:'2026-09-22'}),
  task('past','alice',{dueDate:'2026-09-18'}),
  task('done','alice',{dueDate:'2026-09-20',status:'DONE'})
 ];
 const matches=evaluateAutomation(state,[rule('due',{type:'TASK_DUE_IN',days:2})],NOW);
 assert.deepEqual(matches.map(row=>row.subjectKey),['task:edge','task:today']);
 assert.ok(matches.every(row=>row.severity==='REMINDER'));
 assert.deepEqual(matches.map(row=>row.conditionKey),['TASK_DUE_IN:2:2026-09-21','TASK_DUE_IN:2:2026-09-19']);
});

test('TASK_OVERDUE_FOR matches only open tasks at or beyond the exact Bangkok-day threshold',()=>{
 const state=fixture();
 state.tasks=[
  task('exact','alice',{dueDate:'2026-09-17'}),
  task('older','bob',{dueDate:'2026-09-16'}),
  task('one-day','alice',{dueDate:'2026-09-18'}),
  task('today','alice',{dueDate:'2026-09-19'}),
  task('cancelled','alice',{dueDate:'2026-09-01',status:'CANCELLED'})
 ];
 const matches=evaluateAutomation(state,[rule('overdue',{type:'TASK_OVERDUE_FOR',days:2})],NOW);
 assert.deepEqual(matches.map(row=>row.subjectKey),['task:exact','task:older']);
 assert.ok(matches.every(row=>row.severity==='ESCALATION'));
});

test('ACTION_OPEN_FOR reuses authoritative PM Action Center and fires exactly on the configured hour threshold',()=>{
 const state=fixture();state.members.push(member('pm2','PM'));
 state.tasks=[
  task('exact','alice',{status:'BLOCKED',updatedAt:'2026-09-18T03:00:00.000Z'}),
  task('young','bob',{status:'BLOCKED',updatedAt:'2026-09-18T03:00:01.000Z'}),
  task('wrong-kind','alice',{status:'IN_REVIEW',requiresReview:true,updatedAt:'2026-09-18T00:00:00.000Z'})
 ];
 const matches=evaluateAutomation(state,[rule('open',{type:'ACTION_OPEN_FOR',kinds:['TASK_BLOCKED'],hours:24})],NOW);
 assert.equal(matches.length,1);
 assert.equal(matches[0].subjectKey,'action:action:TASK_BLOCKED:exact');
 assert.equal(matches[0].ownerId,'alice');
 assert.equal(matches[0].href,'/tasks?task=exact');
 assert.equal(matches[0].conditionKey,'ACTION_OPEN_FOR:24:TASK_BLOCKED:2026-09-18T03:00:00.000Z');
});

test('disabled/deleted rules do not match and output ordering is deterministic by rule then subject',()=>{
 const state=fixture();
 state.tasks=[task('z','alice',{dueDate:'2026-09-20'}),task('a','bob',{dueDate:'2026-09-20'})];
 const enabled=rule('b-rule',{type:'TASK_DUE_IN',days:3});
 const earlier=rule('a-rule',{type:'TASK_DUE_IN',days:3});
 const disabled={...rule('disabled',{type:'TASK_DUE_IN',days:3}),enabled:false};
 const deleted={...rule('deleted',{type:'TASK_DUE_IN',days:3}),deletedAt:NOW};
 const first=evaluateAutomation(state,[enabled,disabled,deleted,earlier],NOW);
 const second=evaluateAutomation(state,[earlier,enabled],NOW);
 assert.deepEqual(first.map(row=>`${row.ruleId}|${row.subjectKey}`),['a-rule|task:a','a-rule|task:z','b-rule|task:a','b-rule|task:z']);
 assert.deepEqual(second,first);
});
