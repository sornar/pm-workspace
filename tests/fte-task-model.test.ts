import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {fixture,envelope} from './fixtures.ts';

test('new Tasks require explicit Work Type and positive estimate',()=>{
 assert.throws(()=>applyCommand(fixture(),'alice',envelope({type:'CREATE_TASK',fields:{title:'Missing',workstream:'MASTER_DATA'} as any})),/VALIDATION/);
 assert.throws(()=>applyCommand(fixture(),'alice',envelope({type:'CREATE_TASK',fields:{title:'Zero',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:0}})),/VALIDATION/);
 const created=applyCommand(fixture(),'alice',envelope({type:'CREATE_TASK',fields:{title:'BAU',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8}}));
 assert.equal(created.state.tasks.at(-1)?.workType,'BAU');
 assert.equal(created.state.tasks.at(-1)?.estimatedHours,8);
});

test('PROJECT requires Project while BAU and ADHOC do not',()=>{
 assert.throws(()=>applyCommand(fixture(),'alice',envelope({type:'CREATE_TASK',fields:{title:'Project',workstream:'MASTER_DATA',workType:'PROJECT',estimatedHours:8}})),/VALIDATION/);
 assert.doesNotThrow(()=>applyCommand(fixture(),'alice',envelope({type:'CREATE_TASK',fields:{title:'Adhoc',workstream:'MASTER_DATA',workType:'ADHOC',estimatedHours:2}})));
});

test('existing legacy estimate may stay null but cannot be cleared once estimated',()=>{
 const legacy=fixture();legacy.tasks[0].estimatedHours=null;
 assert.doesNotThrow(()=>applyCommand(legacy,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Still legacy'}})));
 const estimated=applyCommand(legacy,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{estimatedHours:12}})).state;
 assert.equal(estimated.tasks[0].estimatedHours,12);
 assert.throws(()=>applyCommand(estimated,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:2,patch:{estimatedHours:null}})),/VALIDATION/);
});

test('updating Work Type validates the resulting Project relationship',()=>{
 const state=fixture();
 assert.throws(()=>applyCommand(state,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{workType:'PROJECT'}})),/VALIDATION/);
 assert.doesNotThrow(()=>applyCommand(state,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{workType:'ADHOC'}})));
});
