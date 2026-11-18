import type {Member,State} from './model.ts';
import type {FteCapacityOverride} from './fte-model.ts';
import {fail} from './validation.ts';

export interface CalendarData {version:number;exceptions:{date:string;name:string;working:boolean}[];effectiveFrom:string;}
/** Validate persisted calendar data without repairing or mutating it. */
export function validateCalendarDocument(state:Pick<State,'current'>):void {
 const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
 const invalid=():never=>fail('STATE_DATA','Invalid persisted work calendar.',503);
 const validDate=(value:unknown):value is string=>{if(typeof value!=='string')return false;try{checkedDate(value);return true;}catch{return false;}};
 let count=0;
 for(const row of state.current??[]){
  const body:unknown=row.body,document=object(body)?body.document:undefined;
  if(!(row.kind==='planning'&&row.entityId==='calendar')&&row.id!=='planning:calendar'&&!(object(document)&&document.kind==='calendar'))continue;
  if(++count>1||row.kind!=='planning'||row.id!=='planning:calendar'||row.entityId!=='calendar'||!object(body)||body.id!=='calendar'||Object.keys(body).some(key=>!['id','document'].includes(key)))invalid();
  if(!object(document))invalid();
  const doc=document as Record<string,unknown>;
  if(Object.keys(doc).some(key=>!['kind','version','exceptions','effectiveFrom'].includes(key))||doc.kind!=='calendar'||!Number.isSafeInteger(doc.version)||Number(doc.version)<1||!validDate(doc.effectiveFrom)||new Date(doc.effectiveFrom+'T00:00:00Z').getUTCDay()!==1||!Array.isArray(doc.exceptions)||doc.exceptions.length>2000)invalid();
  const dates=new Set<string>();
  for(const value of doc.exceptions as unknown[]){
   if(!object(value))invalid();
   const exception=value as Record<string,unknown>;
   if(Object.keys(exception).some(key=>!['date','name','working'].includes(key))||!validDate(exception.date)||typeof exception.name!=='string'||!exception.name.trim()||exception.name.length>160||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(exception.name)||typeof exception.working!=='boolean')invalid();
   const date=exception.date as string;if(dates.has(date))invalid();dates.add(date);
  }
 }
}
export function getCalendar(state:Pick<State,'current'>):CalendarData {
 validateCalendarDocument(state);
 const document=state.current?.find(row=>row.kind==='planning'&&row.entityId==='calendar')?.body.document as (CalendarData&{kind:string})|undefined;
 return document?.kind==='calendar'?structuredClone({version:document.version,exceptions:document.exceptions,effectiveFrom:document.effectiveFrom}):{version:0,exceptions:[],effectiveFrom:''};
}
function checkedDate(date:string):Date {const result=new Date(`${date}T00:00:00Z`);if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(result.getTime())||result.toISOString().slice(0,10)!==date)throw new Error('Invalid calendar date');return result;}
export function shiftCalendarDate(date:string,days:number):string {const value=checkedDate(date);value.setUTCDate(value.getUTCDate()+days);return value.toISOString().slice(0,10);}
export function isWorkingDay(date:string,calendar:CalendarData):boolean {
 const weekday=checkedDate(date).getUTCDay();
 const exception=(!calendar.effectiveFrom||date>=calendar.effectiveFrom)?calendar.exceptions.find(row=>row.date===date):undefined;
 return exception?.working??(weekday!==0&&weekday!==6);
}
export function addWorkingDays(start:string,offset:number,calendar:CalendarData):string {
 checkedDate(start);if(!Number.isSafeInteger(offset)||offset<0||offset>10000)throw new Error('Working-day offset must be between 0 and 10000');
 let date=start,remaining=offset;
 for(let attempts=0;attempts<40000;attempts++,date=shiftCalendarDate(date,1)){if(isWorkingDay(date,calendar)){if(remaining===0)return date;remaining--;}}
 throw new Error('Calendar range exceeds supported limit');
}
export function workingDaysBetween(start:string,end:string,calendar:CalendarData):string[] {
 checkedDate(start);checkedDate(end);const result:string[]=[];
 for(let date=start,count=0;date<=end;date=shiftCalendarDate(date,1),count++){if(count>40000)throw new Error('Calendar range exceeds supported limit');if(isWorkingDay(date,calendar))result.push(date);}
 return result;
}
/** Signed working-day distance excluding the baseline date and including later working days. */
export function workingDayDelta(from:string,to:string,calendar:CalendarData):number {
 checkedDate(from);checkedDate(to);if(from===to)return 0;
 if(from<to)return workingDaysBetween(shiftCalendarDate(from,1),to,calendar).length;
 return -workingDaysBetween(shiftCalendarDate(to,1),from,calendar).length;
}
export function calendarCapacity(member:Pick<Member,'id'|'defaultWeeklyCapacityHours'>,overrides:FteCapacityOverride[],weekStart:string,calendar:CalendarData):number|null {
 const override=overrides.find(row=>row.memberId===member.id&&row.weekStart===weekStart);
 if(override)return override.capacityHours;
 const base=member.defaultWeeklyCapacityHours;if(base===null)return null;
 return base/5*workingDaysBetween(weekStart,shiftCalendarDate(weekStart,6),calendar).length;
}
