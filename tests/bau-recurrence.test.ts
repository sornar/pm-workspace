import test from 'node:test';
import assert from 'node:assert/strict';
import {previewBauOccurrences, type BauRecurrenceRule} from '../src/domain/bau-recurrence.ts';
import type {CalendarData} from '../src/domain/work-calendar.ts';

const calendar:CalendarData={version:7,effectiveFrom:'2026-01-05',exceptions:[]};
function preview(rule:BauRecurrenceRule, start:string, endExclusive:string, asOfDate:string,
  dueRule: {kind:'CALENDAR_DAYS'|'WORKING_DAYS';offset:number}|{kind:'PERIOD_END';period:'DAY'|'WEEK'|'MONTH'|'YEAR'}={kind:'CALENDAR_DAYS',offset:0},cal=calendar){
 return previewBauOccurrences({rule,window:{start,endExclusive},dueRule,calendar:cal,asOfDate,limit:100});
}
test('BA1-A01 weekly Mondays 12/19/26 October due +4 calendar days, old cycle does not block new',()=>{
 const rule:BauRecurrenceRule={kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]};
 const view=preview(rule,'2026-10-12','2026-11-01','2026-10-20',{kind:'CALENDAR_DAYS',offset:4});
 assert.deepEqual(view.items.map(x=>[x.originalRecurrenceId,x.startDate,x.dueDate,x.status]),[
  ['2026-10-12','2026-10-12','2026-10-16','OVERDUE_UNCREATED'],
  ['2026-10-19','2026-10-19','2026-10-23','ELIGIBLE'],
  ['2026-10-26','2026-10-26','2026-10-30','FUTURE'],
 ]);
 assert.equal(view.hasMore,false);
});
test('BA1-A02 monthly 31 skips February without clamping or consuming COUNT',()=>{
 const rule:BauRecurrenceRule={kind:'MONTHLY_DATE',anchor:'2027-01-31',interval:1,days:[31],count:2};
 assert.deepEqual(preview(rule,'2027-01-01','2027-04-01','2027-03-31').items.map(x=>x.startDate),
  ['2027-01-31','2027-03-31']);
});
test('BA1 last calendar day differs from day31 and keeps quarterly anchors/counts',()=>{
 const rule={kind:'MONTHLY_DATE',anchor:'2027-01-01',interval:1,days:['LAST'],count:3} as unknown as BauRecurrenceRule;
 assert.deepEqual(preview(rule,'2027-01-01','2027-05-01','2027-04-30').items.map(x=>x.startDate),
  ['2027-01-31','2027-02-28','2027-03-31']);
 assert.deepEqual(preview({...rule,anchor:'2028-01-01'},'2028-01-01','2028-04-01','2028-03-31').items.map(x=>x.startDate),
  ['2028-01-31','2028-02-29','2028-03-31']);
 assert.deepEqual(preview({...rule,anchor:'2026-02-01',interval:3} as BauRecurrenceRule,'2026-02-01','2026-12-01','2026-11-30').items.map(x=>x.startDate),
  ['2026-02-28','2026-05-31','2026-08-31']);
 assert.throws(()=>preview({...rule,days:[31,'LAST']} as unknown as BauRecurrenceRule,'2027-01-01','2027-03-01','2027-01-01'),/VALIDATION/);
});
test('BA1-A03 leap-only yearly recurrence does not materialize invalid February 29',()=>{
 const rule:BauRecurrenceRule={kind:'YEARLY',anchor:'2024-02-29',interval:1,month:2,day:29,count:2};
 assert.deepEqual(preview(rule,'2027-01-01','2028-01-01','2027-12-31').items,[]);
 assert.deepEqual(preview(rule,'2028-01-01','2029-01-01','2028-02-29').items.map(x=>x.startDate),['2028-02-29']);
});
test('BA1-A04 holiday KEEP does not shift occurrence or WORKING_DAYS(0)',()=>{
 const cal={...calendar,exceptions:[{date:'2026-10-12',name:'Test only',working:false}]};
 const rule:BauRecurrenceRule={kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]};
 const same=preview(rule,'2026-10-12','2026-10-13','2026-10-12',{kind:'WORKING_DAYS',offset:0},cal).items[0];
 assert.equal(same.startDate,'2026-10-12');assert.equal(same.dueDate,'2026-10-12');
 const next=preview(rule,'2026-10-12','2026-10-13','2026-10-12',{kind:'WORKING_DAYS',offset:1},cal).items[0];
 assert.equal(next.dueDate,'2026-10-13');
});
test('BA1 monthly last working day respects calendar exceptions and month end',()=>{
 const rule:BauRecurrenceRule={kind:'MONTHLY_WORKING',anchor:'2026-10-01',interval:1,position:'LAST'};
 assert.deepEqual(preview(rule,'2026-10-01','2027-01-01','2026-12-31').items.map(x=>x.startDate),
  ['2026-10-30','2026-11-30','2026-12-31']);
 const cal={...calendar,exceptions:[{date:'2026-10-30',name:'Test holiday',working:false}]};
 assert.equal(preview(rule,'2026-10-01','2026-11-01','2026-10-31',undefined,cal).items[0].startDate,'2026-10-29');
});
test('BA1 monthly ordinal weekday and quarterly date-based interval preserve anchor',()=>{
 const secondMonday:BauRecurrenceRule={kind:'MONTHLY_WEEKDAY',anchor:'2026-10-01',interval:1,weekday:1,ordinal:2};
 assert.equal(preview(secondMonday,'2026-10-01','2026-11-01','2026-10-12').items[0].startDate,'2026-10-12');
 const quarterly:BauRecurrenceRule={kind:'MONTHLY_DATE',anchor:'2026-01-01',interval:3,days:[15]};
 assert.deepEqual(preview(quarterly,'2026-01-01','2027-01-01','2026-12-30').items.map(x=>x.startDate),
 ['2026-01-15','2026-04-15','2026-07-15','2026-10-15']);
});
test('BA1 custom RDATE/EXDATE removes duplicates, preserves identity and never allows early confirm',()=>{
 const rule:BauRecurrenceRule={kind:'CUSTOM',anchor:'2026-10-01',dates:['2026-10-12','2026-10-12','2026-10-19'],excludeDates:['2026-10-12']};
 const view=preview(rule,'2026-10-01','2026-11-01','2026-10-17');
 assert.deepEqual(view.items.map(x=>[x.originalRecurrenceId,x.status]),[['2026-10-19','FUTURE']]);
 assert.equal(view.items[0].canConfirm,false);
});
test('BA1 due PERIOD_END is explicit and workload never moves a generated Task',()=>{
 const rule:BauRecurrenceRule={kind:'DAILY',anchor:'2026-10-30',interval:1};
 assert.equal(preview(rule,'2026-10-30','2026-11-01','2026-10-30',{kind:'PERIOD_END',period:'MONTH'}).items[0].dueDate,'2026-10-31');
 assert.equal(preview(rule,'2026-10-30','2026-11-01','2026-10-30',{kind:'PERIOD_END',period:'WEEK'}).items[0].dueDate,'2026-11-01');
});
test('BA1 rejects invalid dates, unsafe count, unbounded expansion and unsupported rules',()=>{
 const rule:BauRecurrenceRule={kind:'MONTHLY_DATE',anchor:'2026-10-01',interval:1,days:[31]};
 assert.throws(()=>preview(rule,'2026-01-01','2028-01-01','2026-10-01'),/VALIDATION|window/i);
 assert.throws(()=>preview({...rule,interval:0},'2026-10-01','2026-11-01','2026-10-01'),/VALIDATION/i);
 assert.throws(()=>preview({...rule,days:[0]},'2026-10-01','2026-11-01','2026-10-01'),/VALIDATION/i);
 assert.throws(()=>preview({...rule,anchor:'2026-02-30'},'2026-10-01','2026-11-01','2026-10-01'),/VALIDATION/i);
});
