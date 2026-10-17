import {isWorkingDay,shiftCalendarDate,type CalendarData} from './work-calendar.ts';

export interface WeeklyBauDates {
 nominalDate:string;
 startDate:string;
 dueDate:string;
 startLocalAt:string;
 dueLocalAt:string;
 timeZone:'Asia/Bangkok';
 calendarVersion:number;
}

/** B09: fail closed on normalized invalid dates and clock values, including signed approval receipts. */
export function bauTimestampMilliseconds(value:string):number {
 const parts=typeof value==='string'
  ?/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value)
  :null;
 if(!parts)throw new RangeError('BAU timestamp with explicit timezone offset is required.');
 try{shiftCalendarDate(parts[1],0);}catch{throw new RangeError('Invalid BAU calendar date.');}
 if(Number(parts[2])>23||Number(parts[3])>59||Number(parts[4])>59
  ||(parts[5]!=='Z'&&(Number(parts[5].slice(1,3))>23||Number(parts[5].slice(4))>59)))
  throw new RangeError('Invalid BAU timestamp clock or timezone.');
 const ms=Date.parse(value);
 if(!Number.isFinite(ms))throw new RangeError('Invalid BAU timestamp.');
 return ms;
}
function bangkokDate(value:Date):string {
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(value);
 const read=(type:string)=>parts.find(part=>part.type===type)?.value??'';
 return read('year')+'-'+read('month')+'-'+read('day');
}
/** Q07: the first automatic cycle is the next Bangkok Monday after approval, never the current started week. */
export function nextBauNominalMondayAfterApproval(approvedAt:string):string {
 const local=bangkokDate(new Date(bauTimestampMilliseconds(approvedAt)));
 const weekday=new Date(local+'T00:00:00Z').getUTCDay();
 const days=weekday===1?7:(8-weekday)%7;
 return shiftCalendarDate(local,days);
}

/** B06–B08: pure policy preview only; Task creation still requires an approved, actor-scoped config. */
export function planWeeklyBauDates(nominalMonday:string,calendar:CalendarData):WeeklyBauDates {
 const monday=shiftCalendarDate(nominalMonday,0);
 if(new Date(monday+'T00:00:00Z').getUTCDay()!==1)throw new RangeError('Weekly BAU anchor must be Monday.');
 if(!calendar||!Number.isSafeInteger(calendar.version)||calendar.version<0||!Array.isArray(calendar.exceptions))
  throw new RangeError('Valid work calendar is required.');
 let startDate='',dueDate='';
 for(let day=0;day<5;day++){
  const date=shiftCalendarDate(monday,day);
  if(isWorkingDay(date,calendar)){startDate=date;break;}
 }
 for(let day=4;day>=0;day--){
  const date=shiftCalendarDate(monday,day);
  if(isWorkingDay(date,calendar)){dueDate=date;break;}
 }
 if(!startDate||!dueDate||startDate>dueDate)throw new RangeError('No working day available in the nominal BAU week.');
 return {
  nominalDate:monday,startDate,dueDate,
  startLocalAt:startDate+'T09:00:00+07:00',
  dueLocalAt:dueDate+'T17:00:00+07:00',
  timeZone:'Asia/Bangkok',calendarVersion:calendar.version
 };
}
