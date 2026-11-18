import type {BauRecurrenceRule,BauDueRule} from './bau-recurrence.ts';
import {shiftCalendarDate} from './work-calendar.ts';

export const bauWeekdays={en:['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'],
 th:['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัสบดี','ศุกร์','เสาร์']} as const;
export function bauBangkokToday(now=new Date()):string{
 return new Date(now.getTime()+7*3600000).toISOString().slice(0,10);
}
export function bauDefaultWindow(now=new Date()):{start:string;endExclusive:string}{
 const today=bauBangkokToday(now);
 return {start:shiftCalendarDate(today,-7),endExclusive:shiftCalendarDate(today,84)};
}
export function describeBauRule(rule:BauRecurrenceRule,language:string):string{
 const th=language==='th',weekdays=th?bauWeekdays.th:bauWeekdays.en;
 const every=(n:number,unit:string)=>th?`ทุก ${n} ${unit}`:`Every ${n} ${unit}`;
 let summary:string;
 switch(rule.kind){
  case 'DAILY':summary=every(rule.interval,rule.workingOnly?(th?'วันทำงาน':'working days'):(th?'วัน':'days'));break;
  case 'WEEKLY':summary=every(rule.interval,th?'สัปดาห์':'weeks')+' · '+rule.weekdays.map(day=>weekdays[day]).join(', ');break;
  case 'MONTHLY_DATE':summary=every(rule.interval,th?'เดือน':'months')+' · '+(rule.days[0]==='LAST'?(th?'วันสุดท้ายของเดือน':'last calendar day'):(th?'วันที่ ':'dates ')+rule.days.join(', '));break;
  case 'MONTHLY_WEEKDAY':{
   const ordinal=rule.ordinal==='LAST'?(th?'สุดท้าย':'last'):th?`ลำดับที่ ${rule.ordinal}`:['first','second','third','fourth','fifth'][rule.ordinal-1];
   summary=every(rule.interval,th?'เดือน':'months')+' · '+(th?`วัน${weekdays[rule.weekday]}${ordinal}`:`${ordinal} ${weekdays[rule.weekday]}`);break;
  }
  case 'MONTHLY_WORKING':summary=every(rule.interval,th?'เดือน':'months')+' · '+(rule.position==='LAST'?(th?'วันทำงานสุดท้าย':'last working day'):(th?'วันทำงานแรก':'first working day'));break;
  case 'YEARLY':summary=every(rule.interval,th?'ปี':'years')+' · '+String(rule.month).padStart(2,'0')+'-'+String(rule.day).padStart(2,'0');break;
  case 'CUSTOM':summary=th?`${rule.dates.length} วันที่ระบุเอง`:`${rule.dates.length} explicit dates`;break;
 }
 summary+=(th?' · เริ่ม ':' · Anchor ')+rule.anchor;
 if(rule.count!==undefined)summary+=th?` · ${rule.count} รอบที่มีวันที่ถูกต้อง`:` · ${rule.count} valid occurrences`;
 if(rule.until)summary+=(th?' · ถึงวันที่เดิมรวม ':' · Through original date inclusive ')+rule.until;
 if(rule.extraDates?.length)summary+=th?` · เพิ่ม ${rule.extraDates.length} วัน`:` · ${rule.extraDates.length} additional dates`;
 if(rule.excludeDates?.length)summary+=th?` · ยกเว้น ${rule.excludeDates.length} วัน`:` · ${rule.excludeDates.length} excluded dates`;
 return summary;
}
export function describeBauDueRule(rule:BauDueRule,language:string):string{
 const th=language==='th';
 if(rule.kind==='CALENDAR_DAYS')return th?`${rule.offset} วันปฏิทินหลังวันเริ่ม`:`${rule.offset} calendar days after start`;
 if(rule.kind==='WORKING_DAYS')return th?`${rule.offset} วันทำงานหลังวันเริ่ม${rule.offset===0?' · คงวันเริ่มเดิมแม้เป็นวันหยุด':''}`:
  `${rule.offset} working days after start${rule.offset===0?' · keep original start even on a holiday':''}`;
 return 'period' in rule?({DAY:th?'สิ้นวันเริ่ม':'End of start day',WEEK:th?'สิ้นสัปดาห์ (อาทิตย์)':'End of week (Sunday)',
  MONTH:th?'สิ้นเดือน':'End of month',YEAR:th?'สิ้นปี':'End of year'})[rule.period]:'';
}
/** Visible defaults only for fields belonging to the newly selected frequency; common limits survive. */
export function switchBauRuleKind(rule:BauRecurrenceRule,kind:BauRecurrenceRule['kind']):BauRecurrenceRule{
 const common={anchor:rule.anchor,...(rule.count!==undefined?{count:rule.count}:{}),...(rule.until?{until:rule.until}:{}),
  ...(rule.extraDates?{extraDates:[...rule.extraDates]}:{}),...(rule.excludeDates?{excludeDates:[...rule.excludeDates]}:{})};
 switch(kind){
  case 'DAILY':return {...common,kind,interval:1};
  case 'WEEKLY':return {...common,kind,interval:1,weekdays:[1]};
  case 'MONTHLY_DATE':return {...common,kind,interval:1,days:[Number(rule.anchor.slice(8,10))]};
  case 'MONTHLY_WEEKDAY':return {...common,kind,interval:1,weekday:1,ordinal:1};
  case 'MONTHLY_WORKING':return {...common,kind,interval:1,position:'LAST'};
  case 'YEARLY':return {...common,kind,interval:1,month:Number(rule.anchor.slice(5,7)),day:Number(rule.anchor.slice(8,10))};
  case 'CUSTOM':return {...common,kind,dates:[rule.anchor]};
 }
}
