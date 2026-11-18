import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand,commandHash} from '../src/domain/engine.ts';
import {parsePlanningCommand} from '../src/domain/planning-validation.ts';
import {applyPlanningCommand} from '../src/domain/planning-engine.ts';
import {planningData} from '../src/domain/planning-selectors.ts';
import {DEFAULT_TEAMS,type Command,type State} from '../src/domain/model.ts';
import type {PlanningCommand} from '../src/domain/planning-model.ts';
import {fixture,envelope,NOW,task} from './fixtures.ts';

const legacy={type:'CREATE_PROJECT_PLAN',projectId:'synthetic-project',title:'Old title',startDate:'2026-09-14',ownerId:'alice'} as const;
const cast=(command:unknown)=>command as Command;
function source():State{
 const state=fixture();state.members.forEach(member=>member.defaultWeeklyCapacityHours=40);
 state.projects.push({id:'synthetic-project',title:'Current title',description:'',ownerId:'alice',startDate:'2026-09-14',dueDate:'2026-09-14',archived:false,version:2,createdAt:NOW,updatedAt:NOW});
 state.tasks=[task('synthetic-task','alice',{projectId:'synthetic-project',workType:'PROJECT',estimatedHours:8,dueDate:'2026-09-14'})];
 return state;
}

test('legacy normalization and command hash are unchanged; reviewed versions are preserved',()=>{
 const old=parsePlanningCommand(legacy)!;
 assert.equal(Object.hasOwn(old,'reviewedProjectVersion'),false);
 assert.equal(commandHash(old),'dcb1d8b90c6b4ad3c6bb4d1d686247712dbe73bb2ed6a8468f9eade2a96396c6');
 const current=parsePlanningCommand({...legacy,reviewedProjectVersion:100001});
 assert.ok(current&&'reviewedProjectVersion' in current);
 assert.equal(current.reviewedProjectVersion,100001);
 assert.notEqual(commandHash(current),commandHash(old));
});

test('only a positive safe integer supplied for a Project is accepted',()=>{
 for(const value of [undefined,null,0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1]){
  assert.throws(()=>parsePlanningCommand({...legacy,reviewedProjectVersion:value}),/VALIDATION/);
 }
 const blank={type:legacy.type,title:legacy.title,startDate:legacy.startDate,ownerId:legacy.ownerId};
 assert.throws(()=>parsePlanningCommand({...blank,reviewedProjectVersion:1}),/VALIDATION/);
});

test('new legacy and stale Project replans reject without changing the source',()=>{
 const state=source(),before=structuredClone(state);
 assert.throws(()=>applyCommand(state,'pm',envelope(cast(legacy)),NOW),/REPLAN_PROJECT_VERSION_REQUIRED/);
 assert.throws(()=>applyCommand(state,'pm',envelope(cast({...legacy,reviewedProjectVersion:1})),NOW),/REPLAN_PROJECT_VERSION_CONFLICT/);
 assert.deepEqual(state,before);
});

test('ordinary runtime also blocks a matching version until no-gap authority is proven',()=>{
 const state=source(),before=structuredClone(state);
 assert.throws(()=>applyCommand(state,'pm',envelope(cast({...legacy,reviewedProjectVersion:2})),NOW),/REPLAN_ADMISSION_UNAVAILABLE/);
 assert.deepEqual(state,before);
});

test('matching old activity replay precedes the new version precondition',()=>{
 const state=source(),result={id:'legacy-plan',version:1},command=parsePlanningCommand(legacy)!;
 state.activity.push({id:'legacy-event',actorId:'pm',action:legacy.type,entityId:result.id,detail:'Synthetic legacy result',createdAt:NOW,requestId:'legacy-replan',requestHash:commandHash(command),result,changes:{}});
 assert.deepEqual(applyCommand(state,'pm',envelope(cast(legacy),'legacy-replan'),NOW).result,result);
 assert.throws(()=>applyCommand(state,'pm',envelope(cast({...legacy,title:'Different'}),'legacy-replan'),NOW),/IDEMPOTENCY_CONFLICT/);
});

test('matching version snapshots the latest eligible Tasks and future FTE',()=>{
 const state=source();state.tasks[0].title='Latest task';state.tasks[0].version=2;
 state.fte.planAllocations.push({id:'synthetic-allocation',memberId:'alice',weekStart:'2026-09-14',workType:'PROJECT',taskId:'synthetic-task',plannedHours:6,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW});
 const actor=state.members.find(member=>member.id==='pm')!;
 const command=parsePlanningCommand({...legacy,reviewedProjectVersion:2}) as PlanningCommand;
 const result=applyPlanningCommand(state,actor,command,NOW,DEFAULT_TEAMS,undefined,{allowProjectReplan:true});
 const plan=planningData(state,'pm',true).plans.find(row=>row.id===result.result.id);
 assert.ok(plan);
 assert.equal(plan.projectVersion,2);
 assert.equal(plan.tasks[0].title,'Latest task');
 assert.equal(plan.allocations[0].hours,6);
});

test('an explicitly injected synthetic engine fixture creates activity without opening normal runtime',()=>{
 const state=source(),command=cast({...legacy,reviewedProjectVersion:2});
 const result=applyCommand(state,'pm',envelope(command),NOW,DEFAULT_TEAMS,{syntheticReplan:{allowProjectReplan:true}});
 assert.equal(result.state.activity.at(-1)?.action,'CREATE_PROJECT_PLAN');
 assert.equal(result.state.activity.at(-1)?.result.id,result.result.id);
});
