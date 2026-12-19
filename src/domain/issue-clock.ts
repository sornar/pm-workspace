import type {IssueConfig,IssueLimits,IssueSla} from './issue-model.ts';
import {addWorkingDays,isWorkingDay,shiftCalendarDate,workingDayDelta,type CalendarData} from './work-calendar.ts';

export const defaultIssueConfig:IssueConfig={version:0,defaultTeamId:'',limits:{
 CRITICAL:{ackMinutes:60,resolutionMinutes:240}, MAJOR:{ackMinutes:240,resolutionMinutes:960},
 MODERATE:{ackMinutes:480,resolutionMinutes:2400}, MINOR:{ackMinutes:960,resolutionMinutes:4800}
}};
export interface IssueClock extends IssueLimits {
 intervals:{from:string;ms:number}[];
 ackMs:number;resolutionMs:number;since:string;paused:boolean;stopped:boolean;ackStopped:boolean;override:boolean
}
export function startClock(limits:IssueLimits,now:string):IssueClock {
 return {...limits,intervals:[],ackMs:0,resolutionMs:0,since:now,paused:false,stopped:false,ackStopped:false,override:false};
}
const minute=60_000;
const day=(epoch:number)=>new Date(epoch+7*60*minute).toISOString().slice(0,10);

// Bangkok has no seasonal offset. Keep instants in UTC and consult the business calendar by local date.
function* workPeriods(start:number,calendar:CalendarData){
 let date=day(start);
 for(let i=0;i<40000;i++,date=shiftCalendarDate(date,1)){
  if(!isWorkingDay(date,calendar))continue;
  const midnight=Date.parse(date+'T00:00:00+07:00');
  for(const hour of [8,13]){
   const open=midnight+hour*60*minute,end=open+240*minute;
   if(start<end)yield {start:Math.max(open,start),end};
  }
 }
 throw new Error('Issue calendar out of range');
}
function workMs(from:string,to:string,calendar:CalendarData){
 const start=Date.parse(from),end=Date.parse(to);
 if(start>=end)return 0;
 let total=0;
 for(const slot of workPeriods(start,calendar)){
  if(slot.start>=end)break;
  total+=Math.min(slot.end,end)-slot.start;
  if(slot.end>=end)break;
 }
 return total;
}
function deadline(since:string,remaining:number,calendar:CalendarData){
 if(remaining<=0)return since;
 for(const slot of workPeriods(Date.parse(since),calendar)){
  if(slot.end-slot.start>=remaining)return new Date(slot.start+remaining).toISOString();
  remaining-=slot.end-slot.start;
 }
 throw new Error('Issue deadline out of range');
}
// Locate a spent budget in its original active interval. Later status changes,
// pauses, reopens or a revised limit must not move a past deadline to "now".
export function thresholdTime(clock:IssueClock,minutes:number,calendar:CalendarData){
 let remaining=Math.round(minutes*minute);
 for(const interval of clock.intervals){
  if(remaining<=interval.ms)return deadline(interval.from,remaining,calendar);
  remaining-=interval.ms;
 }
 return deadline(clock.since,remaining,calendar);
}
export function reminderTime(resolvedAt:string,days:number,calendar:CalendarData){
 const firstDay=shiftCalendarDate(day(Date.parse(resolvedAt)),1);
 const target=addWorkingDays(firstDay,days-1,calendar);
 return new Date(target+'T08:00:00+07:00').toISOString();
}
export function accrue(clock:IssueClock,now:string,calendar:CalendarData){
 if(Date.parse(now)<=Date.parse(clock.since))return;
 if(!clock.paused&&!clock.stopped){
  const elapsed=workMs(clock.since,now,calendar);
  if(elapsed)clock.intervals=[...clock.intervals,{from:clock.since,ms:elapsed}];
  if(!clock.ackStopped)clock.ackMs+=elapsed;
  clock.resolutionMs+=elapsed;
 }
 clock.since=now;
}
export function projectClock(clock:IssueClock,now:string,resolvedAt:string,calendar:CalendarData):IssueSla {
 const {ackMinutes,resolutionMinutes,paused}=clock;
 const elapsed={...clock};
 accrue(elapsed,now,calendar);
 const compliant=elapsed.ackMs<=ackMinutes*minute&&elapsed.resolutionMs<=resolutionMinutes*minute;
 const overdue=!clock.stopped&&((!clock.ackStopped&&elapsed.ackMs>ackMinutes*minute)||elapsed.resolutionMs>resolutionMinutes*minute);
 return {ackMinutes,resolutionMinutes,paused,compliant,overdue,
  ackElapsed:elapsed.ackMs/minute,resolutionElapsed:elapsed.resolutionMs/minute,
  ackDueAt:clock.ackStopped||paused||clock.stopped?'':deadline(clock.since,ackMinutes*minute-clock.ackMs,calendar),
  resolutionDueAt:paused||clock.stopped?'':thresholdTime(clock,resolutionMinutes,calendar),
  reminderDays:resolvedAt?Math.max(0,workingDayDelta(day(Date.parse(resolvedAt)),day(Date.parse(now)),calendar)):0};
}
