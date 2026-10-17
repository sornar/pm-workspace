import test from 'node:test';
import assert from 'node:assert/strict';
import {nextBauNominalMondayAfterApproval,planWeeklyBauDates} from '../src/domain/bau-weekly-policy.ts';
import type {CalendarData} from '../src/domain/work-calendar.ts';

const calendar:CalendarData={version:7,effectiveFrom:'2026-01-05',exceptions:[]};

test('Q07 first auto-create cycle is the next Bangkok Monday strictly after Config approval',()=>{
 assert.equal(nextBauNominalMondayAfterApproval('2026-10-11T23:59:59+07:00'),'2026-10-12');
 assert.equal(nextBauNominalMondayAfterApproval('2026-10-12T00:00:00+07:00'),'2026-10-19');
 assert.equal(nextBauNominalMondayAfterApproval('2026-10-13T09:00:00+07:00'),'2026-10-19');
 assert.equal(nextBauNominalMondayAfterApproval('2026-10-11T17:30:00Z'),'2026-10-19');
 assert.throws(()=>nextBauNominalMondayAfterApproval('2026-10-12T09:00:00'),/timezone|offset|timestamp/i);
});

test('confirmed B06/B07 weekly BAU plan is Monday 09:00 and Friday 17:00 in Bangkok',()=>{
 const plan=planWeeklyBauDates('2026-10-12',calendar);
 assert.deepEqual(plan,{
  nominalDate:'2026-10-12',startDate:'2026-10-12',dueDate:'2026-10-16',
  startLocalAt:'2026-10-12T09:00:00+07:00',dueLocalAt:'2026-10-16T17:00:00+07:00',
  timeZone:'Asia/Bangkok',calendarVersion:7
 });
});

test('confirmed B08 moves holiday Monday forward and holiday Friday backward without crossing the nominal week',()=>{
 const cal:CalendarData={...calendar,exceptions:[
  {date:'2026-10-12',name:'Monday holiday',working:false},
  {date:'2026-10-16',name:'Friday holiday',working:false}
 ]};
 const plan=planWeeklyBauDates('2026-10-12',cal);
 assert.equal(plan.nominalDate,'2026-10-12');
 assert.equal(plan.startDate,'2026-10-13');
 assert.equal(plan.dueDate,'2026-10-15');
 assert.equal(plan.startLocalAt,'2026-10-13T09:00:00+07:00');
 assert.equal(plan.dueLocalAt,'2026-10-15T17:00:00+07:00');
});

test('a week without eligible workdays is blocked rather than moving the SLA into another week',()=>{
 const cal:CalendarData={...calendar,exceptions:[12,13,14,15,16].map(day=>({
  date:`2026-10-${day}`,name:'Closed',working:false
 }))};
 assert.throws(()=>planWeeklyBauDates('2026-10-12',cal),/working day|unschedulable|week/i);
});

test('weekly planning rejects non-Monday anchors and malformed dates without issuing writes',()=>{
 assert.throws(()=>planWeeklyBauDates('2026-10-13',calendar),/Monday|anchor|week/i);
 assert.throws(()=>planWeeklyBauDates('2026-02-30',calendar),/Invalid|date|week/i);
});
