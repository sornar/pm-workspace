import {dateOnly, fail, record} from './validation.ts';
import {isWorkingDay, shiftCalendarDate, type CalendarData} from './work-calendar.ts';

type Base = {anchor:string;count?:number;until?:string;extraDates?:string[];excludeDates?:string[]};
export type BauRecurrenceRule =
 | (Base & {kind:'DAILY';interval:number;workingOnly?:boolean})
 | (Base & {kind:'WEEKLY';interval:number;weekdays:number[]})
 | (Base & {kind:'MONTHLY_DATE';interval:number;days:number[]|['LAST']})
 | (Base & {kind:'MONTHLY_WEEKDAY';interval:number;weekday:number;ordinal:number|'LAST'})
 | (Base & {kind:'MONTHLY_WORKING';interval:number;position:'FIRST'|'LAST'})
 | (Base & {kind:'YEARLY';interval:number;month:number;day:number})
 | (Base & {kind:'CUSTOM';dates:string[]});
export type BauDueRule =
 | {kind:'CALENDAR_DAYS'|'WORKING_DAYS';offset:number}
 | {kind:'PERIOD_END';period:'DAY'|'WEEK'|'MONTH'|'YEAR'};
export interface BauOccurrence {
 originalRecurrenceId:string; nominalDate:string; startDate:string; dueDate:string;
 status:'FUTURE'|'ELIGIBLE'|'OVERDUE_UNCREATED';canConfirm:boolean;calendarVersion:number;
}
export interface BauPreviewInput {
 rule:BauRecurrenceRule;
 window:{start:string;endExclusive:string};
 dueRule:BauDueRule;
 calendar:CalendarData;
 asOfDate:string;
 limit?:number;
}
function date(value:unknown):string {
 if(typeof value!=='string')fail('VALIDATION','Invalid recurrence date.');
 try {const parsed=dateOnly(value);if(!parsed)fail('VALIDATION','Empty recurrence date.');return parsed;}
 catch {return fail('VALIDATION','Invalid recurrence date.');}
}
function number(value:unknown,min:number,max:number):number {
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)fail('VALIDATION','Invalid recurrence integer.');
 return value;
}
function utc(day:string):Date{return new Date(day+'T00:00:00Z');}
function weekday(day:string):number{return utc(day).getUTCDay();}
function monthDiff(a:string,b:string):number{return (Number(b.slice(0,4))-Number(a.slice(0,4)))*12+Number(b.slice(5,7))-Number(a.slice(5,7));}
function daysBetween(a:string,b:string):number{return Math.round((utc(b).getTime()-utc(a).getTime())/86400000);}
function lastDay(day:string):string {
 const d=utc(day);d.setUTCMonth(d.getUTCMonth()+1,0);return d.toISOString().slice(0,10);
}
function isMonthWorking(day:string,position:'FIRST'|'LAST',calendar:CalendarData):boolean {
 const month=day.slice(0,7);
 if(!isWorkingDay(day,calendar))return false;
 if(position==='FIRST'){
  for(let x=month+'-01';x<day;x=shiftCalendarDate(x,1))if(isWorkingDay(x,calendar))return false;
 }else{
  for(let x=shiftCalendarDate(day,1);x.slice(0,7)===month;x=shiftCalendarDate(x,1))if(isWorkingDay(x,calendar))return false;
 }
 return true;
}
function assertRule(rule:BauRecurrenceRule):void {
 const anchor=date(rule.anchor);
 if(rule.until!==undefined&&date(rule.until)<anchor)fail('VALIDATION','Recurrence end precedes anchor.');
 if(rule.count!==undefined)number(rule.count,1,10000);
 for(const value of [...(rule.excludeDates??[]),...(rule.extraDates??[])])date(value);
 if(rule.kind==='CUSTOM'){
  if(!Array.isArray(rule.dates)||rule.dates.length>5000)fail('VALIDATION','Invalid custom dates.');
  for(const value of rule.dates)date(value);
  return;
 }
 number(rule.interval,1,366);
 if(rule.kind==='DAILY'){
  if(rule.workingOnly!==undefined&&typeof rule.workingOnly!=='boolean')fail('VALIDATION','Invalid working calendar flag.');
  if(rule.workingOnly&&rule.interval!==1)fail('VALIDATION','Working-day recurrence uses every working day in v1.');
 }else if(rule.kind==='WEEKLY'){
  if(!Array.isArray(rule.weekdays)||rule.weekdays.length<1||rule.weekdays.length>7)fail('VALIDATION','Choose one or more weekdays.');
  for(const d of rule.weekdays)number(d,0,6);
  if(new Set(rule.weekdays).size!==rule.weekdays.length)fail('VALIDATION','Duplicate weekday.');
 }else if(rule.kind==='MONTHLY_DATE'){
  if(!Array.isArray(rule.days)||rule.days.length<1||rule.days.length>31)fail('VALIDATION','Choose one or more month dates.');
  if(rule.days[0]==='LAST'){
   if(rule.days.length!==1)fail('VALIDATION','Choose last calendar day or explicit month dates, not both.');
  }else for(const d of rule.days)number(d,1,31);
  if(new Set<number|string>(rule.days).size!==rule.days.length)fail('VALIDATION','Duplicate month date.');
 }else if(rule.kind==='MONTHLY_WEEKDAY'){
  number(rule.weekday,0,6);
  if(rule.ordinal!=='LAST')number(rule.ordinal,1,5);
 }else if(rule.kind==='MONTHLY_WORKING'){
  if(!['FIRST','LAST'].includes(rule.position))fail('VALIDATION','Invalid working-day position.');
 }else if(rule.kind==='YEARLY'){number(rule.month,1,12);number(rule.day,1,31);}
 else fail('VALIDATION','Unsupported recurrence kind.');
}
const ruleFields:Record<string,readonly string[]>={DAILY:['interval','workingOnly'],WEEKLY:['interval','weekdays'],
 MONTHLY_DATE:['interval','days'],MONTHLY_WEEKDAY:['interval','weekday','ordinal'],MONTHLY_WORKING:['interval','position'],
 YEARLY:['interval','month','day'],CUSTOM:['dates']};
/** Calendar-independent strict parsing shared by new writes and browser request journals. */
export function parseBauRule(value:unknown):BauRecurrenceRule {
 const row=record(value),kind=row.kind;
 if(typeof kind!=='string'||!Object.hasOwn(ruleFields,kind))fail('VALIDATION','Unsupported recurrence kind.');
 const fields=['kind','anchor','count','until','extraDates','excludeDates',...ruleFields[kind]];
 if(Object.keys(row).some(key=>!fields.includes(key)))fail('VALIDATION','Unknown recurrence field.');
 for(const key of ['extraDates','excludeDates'])if(row[key]!==undefined){
  const dates=row[key];if(!Array.isArray(dates)||dates.length>5000)fail('VALIDATION','Invalid recurrence date list.');
  for(const value of dates)date(value);
 }
 const parsed=row as unknown as BauRecurrenceRule;assertRule(parsed);return structuredClone(parsed);
}
export function parseBauDueRule(value:unknown):BauDueRule {
 const row=record(value);
 if(row.kind==='CALENDAR_DAYS'||row.kind==='WORKING_DAYS'){
  if(Object.keys(row).some(key=>!['kind','offset'].includes(key)))fail('VALIDATION','Unknown due-date field.');
  number(row.offset,0,3660);
 }else if(row.kind==='PERIOD_END'){
  if(Object.keys(row).some(key=>!['kind','period'].includes(key))||typeof row.period!=='string'||!['DAY','WEEK','MONTH','YEAR'].includes(row.period))fail('VALIDATION','Invalid period-end rule.');
 }else fail('VALIDATION','Unsupported due-date rule.');
 return structuredClone(row as unknown as BauDueRule);
}
function candidate(rule:BauRecurrenceRule, day:string,cal:CalendarData):boolean {
 if(day<rule.anchor)return false;
 if(rule.kind==='CUSTOM')return rule.dates.includes(day);
 if(rule.kind==='DAILY'){
  if(rule.workingOnly)return isWorkingDay(day,cal);
  return daysBetween(rule.anchor,day)%rule.interval===0;
 }
 if(rule.kind==='WEEKLY'){
  const a=shiftCalendarDate(rule.anchor,-((weekday(rule.anchor)+6)%7));
  const b=shiftCalendarDate(day,-((weekday(day)+6)%7));
  return rule.weekdays.includes(weekday(day))&&Math.floor(daysBetween(a,b)/7)%rule.interval===0;
 }
 if(rule.kind==='YEARLY'){
  const years=Number(day.slice(0,4))-Number(rule.anchor.slice(0,4));
  return years%rule.interval===0&&Number(day.slice(5,7))===rule.month&&Number(day.slice(8,10))===rule.day;
 }
 const delta=monthDiff(rule.anchor,day);
 if(delta%rule.interval!==0)return false;
 if(rule.kind==='MONTHLY_DATE')return rule.days[0]==='LAST'?day===lastDay(day):(rule.days as number[]).includes(Number(day.slice(8,10)));
 if(rule.kind==='MONTHLY_WORKING')return isMonthWorking(day,rule.position,cal);
 const w=weekday(day),ordinal=Math.ceil(Number(day.slice(8,10))/7);
 return w===rule.weekday&&(rule.ordinal==='LAST'
   ? shiftCalendarDate(day,7).slice(0,7)!==day.slice(0,7)
   : ordinal===rule.ordinal);
}
export function bauDueDate(start:string,rule:BauDueRule,calendar:CalendarData):string {
 if(rule.kind==='CALENDAR_DAYS')return shiftCalendarDate(start,number(rule.offset,0,3660));
 if(rule.kind==='WORKING_DAYS'){
  let remaining=number(rule.offset,0,3660), cursor=start;
  // Working-day offset 0 deliberately keeps a holiday nominal date unchanged.
  for(let limit=0;remaining>0&&limit<20000;limit++){
   cursor=shiftCalendarDate(cursor,1);
   if(isWorkingDay(cursor,calendar))remaining--;
  }
  if(remaining)fail('VALIDATION','Working-day due range exceeds limit.');
  return cursor;
 }
 if(rule.kind==='PERIOD_END'){
  if(rule.period==='DAY')return start;
  if(rule.period==='WEEK')return shiftCalendarDate(start,(7-weekday(start))%7);
  if(rule.period==='MONTH')return lastDay(start);
  if(rule.period==='YEAR')return start.slice(0,4)+'-12-31';
 }
 return fail('VALIDATION','Unsupported due rule.');
}
/** Read-only bounded nominal-date expansion. Confirmation requires a separate scoped transaction. */
export function previewBauOccurrences(input:BauPreviewInput):{items:BauOccurrence[];hasMore:boolean} {
 const {rule,window,calendar,dueRule}=input;
 assertRule(rule);
 const start=date(window.start),end=date(window.endExclusive),asOf=date(input.asOfDate),anchor=date(rule.anchor);
 const horizon=daysBetween(start,end),lookback=daysBetween(anchor,end);
 if(horizon<1||horizon>366||lookback<0||lookback>40000)fail('VALIDATION','Recurrence window must be 1–366 days with a bounded anchor.');
 const limit=input.limit??100;number(limit,1,100);
 if(!calendar||!Number.isSafeInteger(calendar.version)||calendar.version<0||!Array.isArray(calendar.exceptions))fail('VALIDATION','Calendar data is required.');
 const exclusion=new Set((rule.excludeDates??[]).map(date)),extra=new Set((rule.extraDates??[]).map(date));
 const result:BauOccurrence[]=[];let ordinal=0;
 const all=new Set<string>();
 for(let day=anchor;day<end;day=shiftCalendarDate(day,1)){
  if(rule.until&&day>rule.until)break;
  if(candidate(rule,day,calendar)){
   ordinal++;
   if(rule.count!==undefined&&ordinal>rule.count)break;
   all.add(day);
  }
 }
 for(const day of extra)if(day>=anchor&&day<end&&(!rule.until||day<=rule.until))all.add(day);
 const chosen=[...all].filter(day=>day>=start&&!exclusion.has(day)).sort();
 for(const day of chosen){
  if(result.length>=limit)break;
  const due=bauDueDate(day,dueRule,calendar);
  const status=day>asOf?'FUTURE':due<asOf?'OVERDUE_UNCREATED':'ELIGIBLE';
  result.push({originalRecurrenceId:day,nominalDate:day,startDate:day,dueDate:due,status,canConfirm:day<=asOf,
    calendarVersion:calendar.version});
 }
 return {items:result,hasMore:chosen.length>limit};
}
