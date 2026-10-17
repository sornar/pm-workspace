import type {Member,State} from './model.ts';
import {dateOnly,fail,record,text} from './validation.ts';
import {bangkokWeekStart} from './fte-calculations.ts';
import {materializeCurrent} from './current-state.ts';
import {getCalendar,type CalendarData} from './work-calendar.ts';
import {accessEnforced,actorScope as deriveActorScope,workspaceAdmin,type ActorScope} from './access.ts';
export interface SaveWorkCalendarCommand {type:'SAVE_WORK_CALENDAR';version:number;exceptions:CalendarData['exceptions'];}
export function parseCalendarCommand(input:unknown):SaveWorkCalendarCommand {
 const raw=record(input);
 if(Object.keys(raw).some(key=>!['type','version','exceptions'].includes(key))||raw.type!=='SAVE_WORK_CALENDAR'||typeof raw.version!=='number'||!Number.isSafeInteger(raw.version)||raw.version<0||!Array.isArray(raw.exceptions)||raw.exceptions.length>2000)fail('VALIDATION','Invalid calendar command.');
 const exceptions=raw.exceptions.map(value=>{const row=record(value);if(Object.keys(row).some(key=>!['date','name','working'].includes(key))||typeof row.working!=='boolean')fail('VALIDATION','Invalid calendar exception.');const date=dateOnly(row.date);if(!date)fail('VALIDATION','Calendar date is required.');return {date,name:text(row.name,'Holiday or workday name',160),working:row.working};}).sort((a,b)=>a.date.localeCompare(b.date));
 if(new Set(exceptions.map(row=>row.date)).size!==exceptions.length)fail('VALIDATION','Only one exception per date is allowed.');
 return {type:'SAVE_WORK_CALENDAR',version:raw.version,exceptions};
}
export function applyCalendarCommand(state:State,actor:Member,input:SaveWorkCalendarCommand,now:string,actorScope?:ActorScope){
 const scope=actorScope??deriveActorScope(state.access,actor);if(accessEnforced(state)?!workspaceAdmin(scope):actor.role!=='PM')fail('FORBIDDEN','Only a Workspace Admin can change the work calendar.',403);
 const command=parseCalendarCommand(input),before=getCalendar(state),currentWeek=bangkokWeekStart(now);
 if(command.version!==before.version)fail('CONFLICT','Calendar changed. Refresh and review before saving.',409);
 const oldPast=before.exceptions.filter(row=>row.date<currentWeek),newPast=command.exceptions.filter(row=>row.date<currentWeek);
 if(JSON.stringify(oldPast)!==JSON.stringify(newPast))fail('LOCKED','Past calendar weeks cannot be changed.',409);
 const after:CalendarData={version:before.version+1,exceptions:command.exceptions,effectiveFrom:before.effectiveFrom||currentWeek};
 if(!state.current)state.current=materializeCurrent(state).current;
 const rows=state.current!;const existing=rows.find(row=>row.kind==='planning'&&row.entityId==='calendar');
 const body={id:'calendar',document:{kind:'calendar',...after}};
 if(existing)existing.body=body;else rows.push({id:'planning:calendar',kind:'planning',entityId:'calendar',body});
 return {result:{id:'calendar',version:after.version},detail:'Updated work calendar / ปรับปฏิทินทำงาน',changes:{before,after}};
}
