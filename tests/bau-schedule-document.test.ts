import test from 'node:test';
import assert from 'node:assert/strict';
import type {BauSchedule,BauOverride} from '../server/bau-service.ts';
import {decodeBauScheduleDocument,encodeBauScheduleDocument} from '../server/bau-schedule-document.ts';

const key=(id:string,date:string)=>JSON.stringify([id,date]);
function schedule():BauSchedule {
 const task:BauSchedule['task']={title:'Maintenance',description:'',workstream:'MASTER_DATA',projectId:'',
  ownerId:'alice',priority:'NORMAL',estimatedHours:2,requiresReview:false};
 const rule:BauSchedule['rule']={kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]};
 const dueRule:BauSchedule['dueRule']={kind:'CALENDAR_DAYS',offset:4};
 return {id:'schedule-a',teamId:'MASTER_ORDER_ALLOCATION',ownerId:'alice',task,rule,dueRule,
  status:'ACTIVE',version:3,calendarVersion:1,segments:[{effectiveFrom:'2026-10-12',rule,dueRule,task,version:1}],
  createdBy:'pm',createdAt:'2026-10-10T03:00:00Z',updatedAt:'2026-10-10T03:00:00Z'};
}
test('BA1 storage document round-trips This and Skip without leaking private storage metadata into the schedule',()=>{
 const source=schedule(),overrides:Record<string,BauOverride>={
  [key(source.id,'2026-10-19')]:{startDate:'2026-10-20',dueDate:'2026-10-24',reason:'Moved once'},
  [key(source.id,'2026-10-12')]:{skipped:true,reason:'Explicitly waived'},
 };
 const encoded=encodeBauScheduleDocument(source,overrides);
 assert.equal(encoded.storageFormat,1);
 const decoded=decodeBauScheduleDocument(encoded);
 assert.deepEqual(decoded,{schedule:source,overrides});
 assert.equal('storageFormat' in decoded.schedule,false);
 assert.equal('occurrenceOverrides' in decoded.schedule,false);
});
test('BA1 storage document includes only the exact schedule and sorts original nominal keys deterministically',()=>{
 const source=schedule();
 const encoded=encodeBauScheduleDocument(source,{
  [key(source.id,'2026-10-26')]:{reason:'Second'},
  [key('other-schedule','2026-10-12')]:{reason:'Private other schedule'},
  [key(source.id,'2026-10-19')]:{reason:'First'},
 });
 assert.deepEqual(Object.keys(encoded.occurrenceOverrides),['2026-10-19','2026-10-26']);
 assert.equal(JSON.stringify(encoded).includes('Private other schedule'),false);
});
test('BA1 legacy pre-override document is explicitly supported without changing its schedule',()=>{
 const source=schedule();
 assert.deepEqual(decodeBauScheduleDocument(source),{schedule:source,overrides:{}});
});
test('BA1 tagged documents fail closed when override data is missing, malformed or from an unknown format',()=>{
 const source=schedule();
 for(const broken of [
  {...source,storageFormat:1},
  {...source,storageFormat:1,occurrenceOverrides:[]},
  {...source,storageFormat:2,occurrenceOverrides:{}},
  {...source,storageFormat:1,occurrenceOverrides:{'not-a-date':{reason:'Bad key'}}},
  {...source,storageFormat:1,occurrenceOverrides:{'':{reason:'Empty key'}}},
  {...source,storageFormat:1,occurrenceOverrides:{'2026-10-19':null}},
 ])assert.throws(()=>decodeBauScheduleDocument(broken),/STATE_DATA/);
});
test('BA1 version documents are detached snapshots and cannot lose history through later mutations',()=>{
 const source=schedule(),overrides:Record<string,BauOverride>={[key(source.id,'2026-10-19')]:{reason:'Original'}};
 const document=encodeBauScheduleDocument(source,overrides);
 overrides[key(source.id,'2026-10-19')].reason='Later edit';source.task.title='Later title';
 assert.equal(document.occurrenceOverrides['2026-10-19'].reason,'Original');
 assert.equal(document.task.title,'Maintenance');
 const decoded=decodeBauScheduleDocument(document);decoded.overrides[key(source.id,'2026-10-19')].reason='Local change';
 assert.equal(document.occurrenceOverrides['2026-10-19'].reason,'Original');
});
test('BA1 storage document refuses malformed compound occurrence identities',()=>{
 assert.throws(()=>encodeBauScheduleDocument(schedule(),{'not-json':{reason:'Invalid key'}}),/STATE_DATA/);
});
