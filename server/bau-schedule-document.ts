import type {BauOverride,BauSchedule} from './bau-service.ts';
import {dateOnly,fail} from '../src/domain/validation.ts';

/** Private PostgreSQL JSON document; storage metadata never becomes a public schedule field. */
export interface BauScheduleDocument extends BauSchedule {
 storageFormat:1;
 occurrenceOverrides:Record<string,BauOverride>;
}
const clone=<T>(value:T):T=>structuredClone(value);
const identity=(scheduleId:string,nominal:string)=>JSON.stringify([scheduleId,nominal]);
function object(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))fail('STATE_DATA','Invalid BAU schedule document.',503);
 return value as Record<string,unknown>;
}
function nominalDate(value:unknown):string{
 if(typeof value!=='string'||!value)fail('STATE_DATA','Invalid BAU original recurrence identity.',503);
 try{if(dateOnly(value)!==value)fail('STATE_DATA','Invalid BAU original recurrence identity.',503);}
 catch{fail('STATE_DATA','Invalid BAU original recurrence identity.',503);}
 return value;
}
function overrideValue(value:unknown):BauOverride{
 const row=object(value);
 if(Object.keys(row).some(key=>!['startDate','dueDate','title','ownerId','reason','skipped'].includes(key))||
   typeof row.reason!=='string'||!row.reason.trim()||
   (row.skipped!==undefined&&typeof row.skipped!=='boolean'))fail('STATE_DATA','Invalid persisted BAU occurrence override.',503);
 for(const name of ['startDate','dueDate'])if(row[name]!==undefined)nominalDate(row[name]);
 for(const name of ['title','ownerId'])if(row[name]!==undefined&&(typeof row[name]!=='string'||!row[name].trim()))fail('STATE_DATA','Invalid persisted BAU occurrence override.',503);
 return clone(row) as unknown as BauOverride;
}
export function decodeBauScheduleDocument(value:unknown):{schedule:BauSchedule;overrides:Record<string,BauOverride>}{
 const raw=object(clone(value));
 const {storageFormat,occurrenceOverrides,...schedule}=raw;
 if(typeof schedule.id!=='string'||!schedule.id)fail('STATE_DATA','Invalid BAU schedule identity.',503);
 // The pre-override writer stored plain schedules. Only that explicitly untagged format means no overrides.
 if(storageFormat===undefined){
  if(occurrenceOverrides!==undefined)fail('STATE_DATA','BAU override document has no storage format.',503);
  return {schedule:schedule as unknown as BauSchedule,overrides:{}};
 }
 if(storageFormat!==1)fail('STATE_DATA','Unsupported BAU schedule storage format.',503);
 const entries=object(occurrenceOverrides);
 const overrides=Object.fromEntries(Object.entries(entries).map(([date,override])=>
  [identity(schedule.id as string,nominalDate(date)),overrideValue(override)]));
 return {schedule:schedule as unknown as BauSchedule,overrides};
}
export function encodeBauScheduleDocument(schedule:BauSchedule,allOverrides:Record<string,BauOverride>):BauScheduleDocument{
 const entries:Array<[string,BauOverride]>=[];
 for(const [compound,value] of Object.entries(allOverrides)){
  let pair:unknown;
  try{pair=JSON.parse(compound);}catch{fail('STATE_DATA','Invalid BAU compound occurrence identity.',503);}
  if(!Array.isArray(pair)||pair.length!==2||pair.some(value=>typeof value!=='string'||!value))fail('STATE_DATA','Invalid BAU compound occurrence identity.',503);
  const [scheduleId,date]=pair as [string,string];
  if(scheduleId===schedule.id)entries.push([nominalDate(date),overrideValue(value)]);
 }
 entries.sort(([a],[b])=>a.localeCompare(b));
 return {...clone(schedule),storageFormat:1,occurrenceOverrides:Object.fromEntries(entries)};
}
