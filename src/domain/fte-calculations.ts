import {calendarCapacity,getCalendar,type CalendarData} from './work-calendar.ts';
import type {Member,State} from './model.ts';
import type {CapacityStatus,FteCapacityOverride,WorkType} from './fte-model.ts';

const dateOnly=(value:string|Date):string=>{
 if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value))return value;
 const date=value instanceof Date?value:new Date(value);
 if(!Number.isFinite(date.getTime()))throw new Error('Invalid date');
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
 const get=(type:string)=>parts.find(p=>p.type===type)?.value??'';
 return `${get('year')}-${get('month')}-${get('day')}`;
};
const shift=(value:string,days:number)=>{const d=new Date(value+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};

export function bangkokWeekStart(value:string|Date):string {
 const day=dateOnly(value),weekday=new Date(day+'T00:00:00Z').getUTCDay();
 return shift(day,-((weekday+6)%7));
}
export function actualEditDeadline(weekStart:string):string {return shift(weekStart,13);}
export function canEditActual(state:State,memberId:string,workDate:string,actor:Pick<Member,'id'|'role'>,now:string,privileged=actor.role==='PM'):boolean {
 if(!privileged&&actor.id!==memberId)return false;
 const weekStart=bangkokWeekStart(workDate),sheet=state.fte.weekSheets.find(row=>row.memberId===memberId&&row.weekStart===weekStart);
 const reopen=state.fte.reopenWindows.find(row=>row.memberId===memberId&&row.weekStart===weekStart&&!row.closedAt&&row.expiresAt>now);
 if(reopen&&['REOPENED','RETURNED'].includes(sheet?.status??''))return true;
 if(sheet?.status==='CLOSED')return false;
 if(!privileged&&sheet&& !['OPEN','RETURNED','REOPENED'].includes(sheet.status))return false;
 return dateOnly(now)<=actualEditDeadline(weekStart);
}
export function capacityStatus(utilization:number):CapacityStatus {
 if(utilization<0.8)return 'AVAILABLE';
 if(utilization<0.95)return 'BALANCED';
 if(utilization<=1)return 'NEAR_CAPACITY';
 return 'OVER_CAPACITY';
}
export function effectiveCapacityHours(member:Pick<Member,'id'|'defaultWeeklyCapacityHours'>,overrides:FteCapacityOverride[],weekStart:string,calendar?:CalendarData):number|null {
 return calendar?calendarCapacity(member,overrides,weekStart,calendar):overrides.find(row=>row.memberId===member.id&&row.weekStart===weekStart)?.capacityHours??member.defaultWeeklyCapacityHours;
}
const zero=()=>({BAU:0,PROJECT:0,ADHOC:0,total:0});
export function memberWeekSummary(state:State,memberId:string,weekStart:string){
 const member=state.members.find(m=>m.id===memberId);if(!member)throw new Error('Member not found');
 const plan=zero(),actual=zero();
 for(const row of state.fte.planAllocations)if(row.memberId===memberId&&row.weekStart===weekStart){plan[row.workType]+=row.plannedHours;plan.total+=row.plannedHours;}
 for(const row of state.fte.actualEntries)if(row.memberId===memberId&&bangkokWeekStart(row.workDate)===weekStart){actual[row.workType]+=row.actualHours;actual.total+=row.actualHours;}
 const capacityHours=effectiveCapacityHours(member,state.fte.capacityOverrides,weekStart,getCalendar(state));
 const divisor=capacityHours!=null&&capacityHours>0?capacityHours:null;
 const utilization=divisor==null?null:actual.total/divisor;
 return {capacityHours,plan,actual,planFte:divisor==null?null:plan.total/divisor,actualFte:divisor==null?null:actual.total/divisor,utilization,status:utilization==null?null:capacityStatus(utilization)};
}
export function taskEffortSummary(state:State,taskId:string){
 const task=state.tasks.find(t=>t.id===taskId);if(!task)throw new Error('Task not found');
 const plan=state.fte.planAllocations.filter(row=>row.taskId===taskId).reduce((sum,row)=>sum+row.plannedHours,0);
 const actual=state.fte.actualEntries.filter(row=>row.taskId===taskId).reduce((sum,row)=>sum+row.actualHours,0);
 const estimate=task.estimatedHours;
 return {estimate,plan,actual,variance:actual-plan,remaining:estimate==null?null:Math.max(estimate-actual,0),overEstimate:estimate==null?null:Math.max(actual-estimate,0)};
}
const clockMinutes=(value:string):number=>{const match=/^(\d{2}):(\d{2})$/.exec(value);if(!match)throw new Error('Invalid clock time');const hours=Number(match[1]),minutes=Number(match[2]);if(hours>23||minutes>59)throw new Error('Invalid clock time');return hours*60+minutes;};
export function validateCreditedClockDay(entries:Array<{startTime:string;endTime:string;actualHours:number}>):void {
 const intervals=entries.map(row=>{const start=clockMinutes(row.startTime),end=clockMinutes(row.endTime);if(end<=start)throw new Error('Clock end must be after start');if(!Number.isFinite(row.actualHours)||row.actualHours<=0)throw new Error('Credited effort must be positive');return {start,end};}).sort((a,b)=>a.start-b.start||a.end-b.end);
 let unionMinutes=0,current:typeof intervals[number]|null=null;
 for(const interval of intervals){if(!current){current={...interval};continue;}if(interval.start<=current.end)current.end=Math.max(current.end,interval.end);else{unionMinutes+=current.end-current.start;current={...interval};}}
 if(current)unionMinutes+=current.end-current.start;
 const credited=entries.reduce((sum,row)=>sum+row.actualHours,0);
 if(credited>unionMinutes/60+1e-9)throw new Error(`Credited effort ${credited}h exceeds unique elapsed clock time ${unionMinutes/60}h`);
}
export function workTypeTotals(rows:Array<{workType:WorkType;hours:number}>){const totals=zero();for(const row of rows){totals[row.workType]+=row.hours;totals.total+=row.hours;}return totals;}
