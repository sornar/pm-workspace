import test from 'node:test';
import assert from 'node:assert/strict';
import {comparePlanAllocations} from '../src/domain/plan-comparison.ts';
import type {PlanAllocation} from '../src/domain/planning-model.ts';

const baseline:PlanAllocation[]=[{taskId:'task-a',memberId:'alice',weekStart:'2026-10-05',hours:8,existingAllocationId:'alloc-a',existingAllocationVersion:1}];

test('CP1 replacement keeps total hours while moving all 8h from A to B',()=>{
 const result=comparePlanAllocations(baseline,[
  {...baseline[0],hours:0},
  {taskId:'task-b',memberId:'alice',weekStart:'2026-10-05',hours:8}
 ]);
 assert.deepEqual(result.summary,{baselineHours:8,candidateHours:8,netHours:0,replacementHours:8,releasedCapacityHours:0,additionalCapacityHours:0});
 assert.deepEqual(result.rows.map(row=>[row.taskId,row.baselineHours,row.candidateHours,row.deltaHours]),[
  ['task-a',8,0,-8],
  ['task-b',0,8,8]
 ]);
});

test('CP1 partial replacement releases the unused 3h back to capacity',()=>{
 const result=comparePlanAllocations(baseline,[
  {...baseline[0],hours:0},
  {taskId:'task-b',memberId:'alice',weekStart:'2026-10-05',hours:5}
 ]);
 assert.deepEqual(result.summary,{baselineHours:8,candidateHours:5,netHours:-3,replacementHours:5,releasedCapacityHours:3,additionalCapacityHours:0});
});
