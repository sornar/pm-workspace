import test from 'node:test';
import assert from 'node:assert/strict';
import {bangkokWeekStart,capacityStatus,effectiveCapacityHours,validateCreditedClockDay} from '../src/domain/fte-calculations.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
import {upgradeLegacyState} from '../src/domain/state-upgrade.ts';
import {fixture} from './fixtures.ts';

test('Bangkok week starts Monday and capacity status thresholds are exact',()=>{
 assert.equal(bangkokWeekStart('2026-09-16'),'2026-09-14');
 assert.equal(capacityStatus(0.7999),'AVAILABLE');
 assert.equal(capacityStatus(0.80),'BALANCED');
 assert.equal(capacityStatus(0.95),'NEAR_CAPACITY');
 assert.equal(capacityStatus(1),'NEAR_CAPACITY');
 assert.equal(capacityStatus(1.0001),'OVER_CAPACITY');
});

test('legacy state upgrades without inventing capacity, estimate, ADHOC, or history',()=>{
 const legacy:any=fixture();
 delete legacy.fte;
 for(const member of legacy.members)delete member.defaultWeeklyCapacityHours;
 for(const task of legacy.tasks){delete task.workType;delete task.estimatedHours;}
 legacy.tasks[0].projectId='';legacy.tasks[1].projectId='project-x';
 const upgraded=upgradeLegacyState(legacy);
 assert.equal(upgraded.members[0].defaultWeeklyCapacityHours,null);
 assert.equal(upgraded.tasks[0].workType,'BAU');
 assert.equal(upgraded.tasks[1].workType,'PROJECT');
 assert.equal(upgraded.tasks[0].estimatedHours,null);
 assert.deepEqual(upgraded.fte,emptyFteState());
});

test('effective capacity uses approved weekly override before member default',()=>{
 const state=upgradeLegacyState(fixture());state.members[0].defaultWeeklyCapacityHours=40;
 state.fte.capacityOverrides.push({id:'co1',memberId:state.members[0].id,weekStart:'2026-09-14',capacityHours:32,reasonCategory:'LEAVE',note:'',version:1,createdBy:'pm',createdAt:'2026-09-14T00:00:00.000Z',updatedAt:'2026-09-14T00:00:00.000Z'});
 assert.equal(effectiveCapacityHours(state.members[0],state.fte.capacityOverrides,'2026-09-14'),32);
 assert.equal(effectiveCapacityHours(state.members[0],state.fte.capacityOverrides,'2026-09-21'),40);
});

test('clock credit may overlap but cannot exceed union elapsed time',()=>{
 assert.doesNotThrow(()=>validateCreditedClockDay([
  {startTime:'09:00',endTime:'11:00',actualHours:1.5},
  {startTime:'10:00',endTime:'11:00',actualHours:0.5}
 ]));
 assert.throws(()=>validateCreditedClockDay([
  {startTime:'09:00',endTime:'11:00',actualHours:2},
  {startTime:'10:00',endTime:'11:00',actualHours:1}
 ]),/credited effort/i);
});
