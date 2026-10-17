import test from 'node:test';
import assert from 'node:assert/strict';
import {describeBauRule,describeBauDueRule,bauDefaultWindow,bauBangkokToday,switchBauRuleKind} from '../src/domain/bau-presentation.ts';
import {parseBauRule} from '../src/domain/bau-recurrence.ts';
import type {BauRecurrenceRule} from '../src/domain/bau-recurrence.ts';

test('BA1 form date window follows Bangkok date and stays bounded across UTC day boundaries',()=>{
 assert.deepEqual(bauDefaultWindow(new Date('2026-10-11T18:30:00Z')),{start:'2026-10-05',endExclusive:'2027-01-04'});
});
test('BA1 recurrence descriptions distinguish last calendar day, day31, working days, intervals and nominal limits',()=>{
 const base={anchor:'2026-10-01',interval:1};
 assert.match(describeBauRule({...base,kind:'MONTHLY_DATE',days:['LAST']},'en'),/last calendar day/i);
 assert.match(describeBauRule({...base,kind:'MONTHLY_DATE',days:[31]},'en'),/31/);
 assert.doesNotMatch(describeBauRule({...base,kind:'MONTHLY_DATE',days:[31]},'en'),/last calendar day/i);
 assert.match(describeBauRule({...base,kind:'DAILY',workingOnly:true},'th'),/วันทำงาน/);
 assert.match(describeBauRule({...base,kind:'WEEKLY',interval:2,weekdays:[1,3],count:5},'en'),/2 weeks.*Monday.*Wednesday.*5 valid/i);
 assert.match(describeBauRule({...base,kind:'MONTHLY_WORKING',position:'LAST'},'th'),/วันทำงานสุดท้าย/);
 assert.match(describeBauRule({...base,kind:'MONTHLY_WEEKDAY',weekday:5,ordinal:'LAST'},'en'),/last Friday/i);
 assert.match(describeBauRule({...base,kind:'YEARLY',month:2,day:29,until:'2032-12-31'},'en'),/02-29.*2032-12-31/);
 assert.match(describeBauRule({kind:'CUSTOM',anchor:base.anchor,dates:['2026-10-01','2026-10-03'],excludeDates:['2026-10-03']},'en'),/2 explicit dates.*1 excluded/i);
 assert.match(describeBauDueRule({kind:'WORKING_DAYS',offset:0},'en'),/0 working days.*original start/i);
 assert.match(describeBauDueRule({kind:'PERIOD_END',period:'WEEK'},'en'),/Sunday/);
 assert.match(describeBauDueRule({kind:'PERIOD_END',period:'MONTH'},'th'),/สิ้นเดือน/);
});
test('BA1 frequency changes preserve common anchor and nominal limits without carrying incompatible fields',()=>{
 const source:BauRecurrenceRule={kind:'WEEKLY',anchor:'2028-02-29',interval:3,weekdays:[2],count:4,until:'2029-01-01',extraDates:['2028-03-01'],excludeDates:['2028-04-01']};
 for(const kind of ['DAILY','WEEKLY','MONTHLY_DATE','MONTHLY_WEEKDAY','MONTHLY_WORKING','YEARLY','CUSTOM'] as const){
  const changed=switchBauRuleKind(source,kind);assert.equal(changed.anchor,source.anchor);assert.equal(changed.count,4);assert.equal(changed.until,source.until);
  assert.deepEqual(changed.extraDates,source.extraDates);assert.deepEqual(changed.excludeDates,source.excludeDates);
  assert.doesNotThrow(()=>parseBauRule(changed));
  if(kind!=='WEEKLY')assert.equal(Object.hasOwn(changed,'weekdays'),false);
 }
 assert.deepEqual(switchBauRuleKind(source,'YEARLY'),{kind:'YEARLY',anchor:'2028-02-29',count:4,until:'2029-01-01',
  extraDates:['2028-03-01'],excludeDates:['2028-04-01'],interval:1,month:2,day:29});
 assert.deepEqual(source.weekdays,[2]);
});

// A new schedule starts today; the existing read-only preview window still includes catch-up dates.
test('new BAU anchor uses the Bangkok calendar day without inheriting the seven-day preview lookback',()=>{
 for(const [utc,expected] of [['2026-10-17T16:59:59Z','2026-10-17'],['2026-10-17T17:00:00Z','2026-10-18'],['2026-12-31T18:00:00Z','2027-01-01']]){
  const now=new Date(utc);assert.equal(bauBangkokToday(now),expected);assert.notEqual(bauDefaultWindow(now).start,expected);
 }
 assert.deepEqual(bauDefaultWindow(new Date('2026-10-17T12:00:00Z')),{start:'2026-10-10',endExclusive:'2027-01-09'});
});
