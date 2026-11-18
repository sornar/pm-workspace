import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {planningData} from '../src/domain/planning-selectors.ts';
import {parsePlanningCommand} from '../src/domain/planning-validation.ts';
import type {Command,State} from '../src/domain/model.ts';
import {fixture,envelope,NOW,task} from './fixtures.ts';

const run=(state:State,command:Command)=>applyCommand(state,'pm',envelope(command),NOW);
function source(){
 const state=fixture();state.members.forEach(member=>member.defaultWeeklyCapacityHours=40);
 state.projects.push({id:'synthetic-project',title:'Old source title',description:'',ownerId:'alice',startDate:'2026-09-14',dueDate:'2026-09-14',archived:false,version:1,createdAt:NOW,updatedAt:NOW});
 state.tasks=[task('synthetic-leaf','alice',{projectId:'synthetic-project',workType:'PROJECT',estimatedHours:8,dueDate:'2026-09-14'})];
 return state;
}

test('diagnostic: a client-supplied old title can be applied to a newer source snapshot',()=>{
 const initial=source();
 const changed=run(initial,{type:'UPDATE_PROJECT',id:'synthetic-project',version:1,patch:{title:'New source title'}}).state;
 assert.equal(changed.projects[0].version,2);assert.equal(changed.projects[0].title,'New source title');
 let result=run(changed,{type:'CREATE_PROJECT_PLAN',projectId:'synthetic-project',title:'Old source title',startDate:'2026-09-14',ownerId:'alice'});
 let plan=planningData(result.state,'pm',true).plans.at(-1)!;
 assert.equal(plan.projectVersion,2);assert.equal(plan.title,'Old source title');
 result=run(result.state,{type:'SAVE_PROJECT_PLAN',id:plan.id,version:plan.version,fields:{...plan,allocations:[{taskId:'synthetic-leaf',memberId:'alice',weekStart:'2026-09-14',hours:8}]}});
 plan=planningData(result.state,'pm',true).plans.at(-1)!;
 result=run(result.state,{type:'SUBMIT_PROJECT_PLAN',id:plan.id,version:plan.version});
 plan=planningData(result.state,'pm',true).plans.at(-1)!;
 const approved=run(result.state,{type:'DECIDE_PROJECT_PLAN',id:plan.id,version:plan.version,approved:true,reason:''}).state;
 assert.equal(approved.projects[0].title,'Old source title');
});

test('diagnostic: a task can change while its project version remains unchanged',()=>{
 const changed=run(source(),{type:'UPDATE_TASK',id:'synthetic-leaf',version:1,patch:{title:'New task title'}}).state;
 assert.equal(changed.projects[0].version,1);assert.equal(changed.tasks[0].title,'New task title');
 const created=run(changed,{type:'CREATE_PROJECT_PLAN',projectId:'synthetic-project',title:'Old source title',startDate:'2026-09-14',ownerId:'alice'}).state;
 const plan=planningData(created,'pm',true).plans.at(-1)!;
 assert.equal(plan.projectVersion,1);assert.equal(plan.tasks[0].title,'New task title');
});

test('diagnostic: a future allocation can change while its project version remains unchanged',()=>{
 const changed=run(source(),{type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:'2026-09-14',workType:'PROJECT',taskId:'synthetic-leaf',plannedHours:4}).state;
 assert.equal(changed.projects[0].version,1);
 const created=run(changed,{type:'CREATE_PROJECT_PLAN',projectId:'synthetic-project',title:'Old source title',startDate:'2026-09-14',ownerId:'alice'}).state;
 const plan=planningData(created,'pm',true).plans.at(-1)!;
 assert.equal(plan.projectVersion,1);assert.equal(plan.allocations[0].hours,4);
});

test('diagnostic: the current parser rejects an added expected-project-version field',()=>{
 assert.throws(()=>parsePlanningCommand({type:'CREATE_PROJECT_PLAN',projectId:'synthetic-project',title:'Synthetic plan',startDate:'2026-09-14',ownerId:'alice',expectedProjectVersion:1}),/VALIDATION|Unsupported planning fields/);
});
