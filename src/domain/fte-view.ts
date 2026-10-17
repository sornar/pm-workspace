import {getCalendar} from './work-calendar.ts';
import type {Member,PublicMember,State,Task} from './model.ts';
import type {FteActualEntry,FtePlanAllocation,WorkType} from './fte-model.ts';
import {WORK_TYPES} from './fte-model.ts';
import {bangkokWeekStart,capacityStatus,effectiveCapacityHours,taskEffortSummary} from './fte-calculations.ts';
import {getWorkstreams} from './workstreams.ts';
import {dateOnly,fail} from './validation.ts';
import {taskScheduleView} from './task-schedule.ts';
import {actorScope as deriveActorScope,accessEnforced,can,canManageTask,canReadMember,canReadTask,workspaceAdmin,type ActorScope} from './access.ts';

export interface FteSummaryFilters {teamId?:string;workstreamId?:string;memberId?:string;workType?:WorkType;}
export interface FteTotals {BAU:number;PROJECT:number;ADHOC:number;total:number;}
export interface FteDimensions {taskId:string;taskTitle:string;projectId:string;workstreamId:string;teamId:string;}
export type FteProjectedPlan=FtePlanAllocation&{dimensions:FteDimensions};
export type FteProjectedActual=FteActualEntry&{dimensions:FteDimensions};
export interface FteWorkTypeMix {BAU:{actual:number;plan:number};PROJECT:{actual:number;plan:number};ADHOC:{actual:number;plan:number};}
export interface FteProjectEffort {projectId:string;plannedHours:number;actualHours:number;planEntryCount:number;actualEntryCount:number;}
export interface FteTrendRow {weekStart:string;capacityHours:number;actualHours:number;plannedHours:number;actualFte:number|null;planFte:number|null;utilization:number|null;}
export interface FteActualDetailRow {date:string;member:string;workType:WorkType;taskId:string;task:string;project:string;taskPlannedStart:string;taskDue:string;taskWorkStarted:string;taskWorkFinished:string;taskClosedAt:string;role:'OWNER'|'SUPPORTER'|'UNALLOCATED';entryMode:'DURATION'|'CLOCK';start:string;end:string;elapsed:number|null;creditedHours:number;note:string;approvalStatus:string;}

const zero=():FteTotals=>({BAU:0,PROJECT:0,ADHOC:0,total:0});
const publicMember=(member:Member):PublicMember=>{const {googleSub:_,...safe}=member;return safe;};
const clone=<T>(value:T):T=>structuredClone(value);
const shiftWeek=(week:string,weeks:number)=>{const date=new Date(week+'T00:00:00Z');date.setUTCDate(date.getUTCDate()+weeks*7);return date.toISOString().slice(0,10);};

function validWeekStart(value:string):string {
 const week=dateOnly(value);
 if(!week||bangkokWeekStart(week)!==week)fail('VALIDATION','Week start must be Monday.');
 return week;
}
function validFilters(state:State,filters:FteSummaryFilters):void {
 if(filters.workType&&!WORK_TYPES.includes(filters.workType))fail('VALIDATION','Invalid Work Type.');
 if(filters.memberId)member(state,filters.memberId);
}
function member(state:State,id:string):Member {const value=state.members.find(row=>row.id===id);if(!value)fail('NOT_FOUND','ไม่พบสมาชิก',404);return value;}
function task(state:State,id:string):Task {const value=state.tasks.find(row=>row.id===id);if(!value)fail('NOT_FOUND','ไม่พบงาน',404);return value;}
function workstreamTeams(state:State):Map<string,string>{return new Map(getWorkstreams(state).map(row=>[row.id,row.teamId]));}
function dimensions(state:State,taskId:string,teams=workstreamTeams(state)):FteDimensions {
 if(!taskId)return {taskId:'',taskTitle:'',projectId:'',workstreamId:'',teamId:''};
 const target=task(state,taskId);
 return {taskId:target.id,taskTitle:target.title,projectId:target.projectId,workstreamId:target.workstream,teamId:teams.get(target.workstream)??''};
}
function projectedPlan(state:State,row:FtePlanAllocation,teams:Map<string,string>):FteProjectedPlan{return {...clone(row),dimensions:dimensions(state,row.taskId,teams)};}
function projectedActual(state:State,row:FteActualEntry,teams:Map<string,string>):FteProjectedActual{return {...clone(row),dimensions:dimensions(state,row.taskId,teams)};}
function matchesDimensions(row:{memberId:string;workType:WorkType;taskId:string},dimension:FteDimensions,filters:FteSummaryFilters):boolean {
 if(filters.memberId&&row.memberId!==filters.memberId)return false;
 if(filters.workType&&row.workType!==filters.workType)return false;
 if(filters.workstreamId&&dimension.workstreamId!==filters.workstreamId)return false;
 if(filters.teamId&&dimension.teamId!==filters.teamId)return false;
 return true;
}
function totals<T extends {workType:WorkType}>(rows:T[],hours:(row:T)=>number):FteTotals {
 const value=zero();for(const row of rows){const amount=hours(row);value[row.workType]+=amount;value.total+=amount;}return value;
}
function capacityWarning(capacityHours:number|null):string|null {
 if(capacityHours===null)return 'Capacity is not configured; FTE is unavailable.';
 if(capacityHours===0)return 'Capacity is 0h; FTE is unavailable.';
 return null;
}
function candidateMembers(state:State,weekStart:string):Member[]{
 const historical=new Set<string>();
 for(const row of state.fte.planAllocations)if(row.weekStart===weekStart)historical.add(row.memberId);
 for(const row of state.fte.actualEntries)if(bangkokWeekStart(row.workDate)===weekStart)historical.add(row.memberId);
 for(const row of state.fte.weekSheets)if(row.weekStart===weekStart)historical.add(row.memberId);
 for(const row of state.fte.capacityOverrides)if(row.weekStart===weekStart)historical.add(row.memberId);
 for(const row of state.fte.capacityRequests)if(row.weekStart===weekStart)historical.add(row.memberId);
 for(const row of state.fte.planRequests)if(row.weekStart===weekStart)historical.add(row.memberId);
 for(const row of state.fte.ownerReviews)if(row.weekStart===weekStart)historical.add(row.memberId);
 for(const row of state.fte.reopenWindows)if(row.weekStart===weekStart)historical.add(row.memberId);
 const participants=new Set(state.tasks.map(row=>row.ownerId));
 for(const row of state.fte.supporters)if(row.active)participants.add(row.memberId);
 return state.members.filter(row=>historical.has(row.id)||(row.active&&(row.defaultWeeklyCapacityHours!==null||participants.has(row.id))));
}
function taskMatchesFilters(state:State,target:Task,filters:FteSummaryFilters,teams:Map<string,string>):boolean {
 if(filters.workType&&target.workType!==filters.workType)return false;
 const dimension=dimensions(state,target.id,teams);
 if(filters.workstreamId&&dimension.workstreamId!==filters.workstreamId)return false;
 if(filters.teamId&&dimension.teamId!==filters.teamId)return false;
 if(filters.memberId){
  const participant=target.ownerId===filters.memberId||state.fte.supporters.some(row=>row.taskId===target.id&&row.memberId===filters.memberId&&row.active);
  if(!participant)return false;
 }
 return true;
}
function visibleFteRow(state:State,scope:ActorScope,row:{memberId:string;taskId:string}):boolean{
 if(!accessEnforced(state)||workspaceAdmin(scope))return true;
 if(!row.taskId)return row.memberId===scope.memberId;
 const target=state.tasks.find(task=>task.id===row.taskId);return Boolean(target&&canReadTask(state,scope,target));
}
function canReadFteMember(state:State,scope:ActorScope,memberId:string):boolean{
 if(!accessEnforced(state)||workspaceAdmin(scope)||scope.memberId===memberId||canReadMember(state,scope,memberId))return true;
 return state.tasks.some(target=>(target.ownerId===memberId||state.fte.supporters.some(row=>row.active&&row.taskId===target.id&&row.memberId===memberId))&&canReadTask(state,scope,target));
}
function canReviewMember(state:State,scope:ActorScope,memberId:string):boolean{
 if(!accessEnforced(state))return false;if(workspaceAdmin(scope))return true;
 if((state.access?.teamMemberships??[]).some(row=>row.active&&row.memberId===memberId&&can(scope,'fte.review',row.teamId)))return true;
 return state.tasks.some(target=>(target.ownerId===memberId||state.fte.supporters.some(row=>row.active&&row.taskId===target.id&&row.memberId===memberId))&&canManageTask(state,scope,target,'fte.review'));
}
function summaryWeek(state:State,weekStart:string,filters:FteSummaryFilters,scope:ActorScope){
 const teams=workstreamTeams(state);
 const allPlan=state.fte.planAllocations.filter(row=>row.weekStart===weekStart&&visibleFteRow(state,scope,row)).map(row=>projectedPlan(state,row,teams));
 const allActual=state.fte.actualEntries.filter(row=>bangkokWeekStart(row.workDate)===weekStart&&visibleFteRow(state,scope,row)).map(row=>projectedActual(state,row,teams));
 const filteredPlan=allPlan.filter(row=>matchesDimensions(row,row.dimensions,filters));
 const filteredActual=allActual.filter(row=>matchesDimensions(row,row.dimensions,filters));
 const eligibleMembers=candidateMembers(state,weekStart).filter(row=>canReadFteMember(state,scope,row.id)),members=eligibleMembers.filter(row=>!filters.memberId||row.id===filters.memberId);
 const rows=members.map(value=>{
  const memberPlan=filteredPlan.filter(row=>row.memberId===value.id),memberActual=filteredActual.filter(row=>row.memberId===value.id);
  const plan=totals(memberPlan,row=>row.plannedHours),actual=totals(memberActual,row=>row.actualHours);
  const capacityHours=effectiveCapacityHours(value,state.fte.capacityOverrides,weekStart,getCalendar(state)),divisor=capacityHours!==null&&capacityHours>0?capacityHours:null;
  const utilization=divisor===null?null:(actual.total>0?actual.total:plan.total)/divisor;
  const teamIds=[...new Set([...memberPlan,...memberActual].map(row=>row.dimensions.teamId).filter(Boolean))].sort();
  return {memberId:value.id,memberName:value.name,teamIds,capacityHours,plan,actual,planFte:divisor===null?null:plan.total/divisor,actualFte:divisor===null?null:actual.total/divisor,utilization,utilizationBasis:divisor===null?null:(actual.total>0?'ACTUAL':'PLAN') as 'ACTUAL'|'PLAN'|null,status:utilization===null?null:capacityStatus(utilization),warning:capacityWarning(capacityHours)};
 });
 const plan=totals(filteredPlan,row=>row.plannedHours),actual=totals(filteredActual,row=>row.actualHours);
 const capacityHours=rows.reduce((sum,row)=>sum+(row.capacityHours??0),0),capacityDivisor=capacityHours>0?capacityHours:null;
 const workTypeMix:FteWorkTypeMix={BAU:{actual:actual.BAU,plan:plan.BAU},PROJECT:{actual:actual.PROJECT,plan:plan.PROJECT},ADHOC:{actual:actual.ADHOC,plan:plan.ADHOC}};
 const overEstimateTasks=state.tasks.filter(target=>(!accessEnforced(state)||workspaceAdmin(scope)||canReadTask(state,scope,target))&&taskMatchesFilters(state,target,filters,teams)).filter(target=>(taskEffortSummary(state,target.id).overEstimate??0)>0).length;
 const signals={capacityHours,actualHours:actual.total,plannedHours:plan.total,actualFte:capacityDivisor===null?null:actual.total/capacityDivisor,planFte:capacityDivisor===null?null:plan.total/capacityDivisor,utilization:capacityDivisor===null?null:(actual.total>0?actual.total:plan.total)/capacityDivisor,workTypeMix,overCapacityMembers:rows.filter(row=>row.status==='OVER_CAPACITY').length,overEstimateTasks};
 const projects=new Map<string,FteProjectEffort>();
 const project=(id:string)=>{let value=projects.get(id);if(!value){value={projectId:id,plannedHours:0,actualHours:0,planEntryCount:0,actualEntryCount:0};projects.set(id,value);}return value;};
 for(const row of filteredPlan)if(row.dimensions.projectId){const value=project(row.dimensions.projectId);value.plannedHours+=row.plannedHours;value.planEntryCount++;}
 for(const row of filteredActual)if(row.dimensions.projectId){const value=project(row.dimensions.projectId);value.actualHours+=row.actualHours;value.actualEntryCount++;}
 const projectEffort=[...projects.values()].sort((a,b)=>a.projectId.localeCompare(b.projectId));
 return {rows,signals,projectEffort,memberOptions:eligibleMembers.map(value=>({id:value.id,name:value.name}))};
}

export function fteSummary(state:State,actor:Member,weekStart:string,filters:FteSummaryFilters={},actorScope?:ActorScope){
 validWeekStart(weekStart);validFilters(state,filters);const scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state),admin=workspaceAdmin(scope);
 if(enforced&&!admin&&filters.teamId&&!scope.visibleTeamIds.has(filters.teamId))fail('FORBIDDEN','This Team is outside your FTE scope.',403);
 if(enforced&&!admin&&filters.memberId&&!canReadFteMember(state,scope,filters.memberId))fail('FORBIDDEN','This member is outside your FTE scope.',403);
 const current=summaryWeek(state,weekStart,filters,scope);
 const trend=Array.from({length:6},(_,index)=>shiftWeek(weekStart,index-5)).map(week=>{const view=summaryWeek(state,week,filters,scope).signals;return {weekStart:week,capacityHours:view.capacityHours,actualHours:view.actualHours,plannedHours:view.plannedHours,actualFte:view.actualFte,planFte:view.planFte,utilization:view.utilization} satisfies FteTrendRow;});
 return {weekStart,filters:{...filters},filteredUtilization:!!(filters.teamId||filters.workstreamId||filters.workType),memberOptions:current.memberOptions,rows:current.rows,signals:current.signals,projectEffort:current.projectEffort,trend};
}

export function fteActualDetail(state:State,actor:Member,weekStart:string,filters:FteSummaryFilters={},actorScope?:ActorScope):FteActualDetailRow[]{
 validWeekStart(weekStart);validFilters(state,filters);const scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state),admin=workspaceAdmin(scope);
 if(enforced&&!admin&&filters.teamId&&!scope.visibleTeamIds.has(filters.teamId))fail('FORBIDDEN','This Team is outside your FTE scope.',403);
 if(filters.memberId&&filters.memberId!==actor.id&&(enforced?!canReviewMember(state,scope,filters.memberId):actor.role!=='PM'))fail('FORBIDDEN','คุณไม่มีสิทธิ์ดู Actual ของสมาชิกนี้',403);
 const teams=workstreamTeams(state),projects=new Map(state.projects.map(row=>[row.id,row.title]));
 const mayReview=(row:State['fte']['actualEntries'][number])=>actor.id===row.memberId||(enforced?(row.taskId?(()=>{const target=state.tasks.find(task=>task.id===row.taskId);return Boolean(target&&canManageTask(state,scope,target,'fte.review'));})():admin):actor.role==='PM');
 return state.fte.actualEntries.filter(row=>bangkokWeekStart(row.workDate)===weekStart&&visibleFteRow(state,scope,row)&&mayReview(row)).map(row=>projectedActual(state,row,teams)).filter(row=>matchesDimensions(row,row.dimensions,filters)).map(row=>{
  const value=member(state,row.memberId),target=row.taskId?task(state,row.taskId):null,schedule=target?taskScheduleView(state,target.id):null,sheet=state.fte.weekSheets.find(item=>item.memberId===row.memberId&&item.weekStart===weekStart),review=row.taskId?state.fte.ownerReviews.find(item=>item.memberId===row.memberId&&item.weekStart===weekStart&&item.taskId===row.taskId):null;
  const role:FteActualDetailRow['role']=!target?'UNALLOCATED':target.ownerId===row.memberId?'OWNER':'SUPPORTER';
  return {date:row.workDate,member:value.name,workType:row.workType,taskId:row.taskId,task:row.dimensions.taskTitle,project:target?.projectId?(projects.get(target.projectId)??target.projectId):'',taskPlannedStart:schedule?.plannedStartDate??'',taskDue:schedule?.dueDate??'',taskWorkStarted:schedule?.workStartedDate??'',taskWorkFinished:schedule?.latestDelivery?.workFinishedDate??'',taskClosedAt:schedule?.finalClosedAt??'',role,entryMode:row.entryMode,start:row.startTime,end:row.endTime,elapsed:row.elapsedHours,creditedHours:row.actualHours,note:row.note,approvalStatus:review?.status??sheet?.status??'OPEN'};
 }).sort((a,b)=>a.date.localeCompare(b.date)||a.member.localeCompare(b.member)||a.task.localeCompare(b.task)||a.taskId.localeCompare(b.taskId));
}

export function fteMemberDetail(state:State,actor:Member,memberId:string,weekStart:string,actorScope?:ActorScope){
 validWeekStart(weekStart);const target=member(state,memberId),scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state),admin=workspaceAdmin(scope);
 if(actor.id!==memberId&&(enforced?!canReviewMember(state,scope,memberId):actor.role!=='PM'))fail('FORBIDDEN','คุณไม่มีสิทธิ์ดูรายละเอียด FTE ของสมาชิกนี้',403);
 const teams=workstreamTeams(state),summary=fteSummary(state,actor,weekStart,{memberId},scope).rows.find(row=>row.memberId===memberId)??null;
 const planAllocations=state.fte.planAllocations.filter(row=>row.memberId===memberId&&row.weekStart===weekStart&&visibleFteRow(state,scope,row)).map(row=>projectedPlan(state,row,teams));
 const actualEntries=state.fte.actualEntries.filter(row=>row.memberId===memberId&&bangkokWeekStart(row.workDate)===weekStart&&visibleFteRow(state,scope,row)).map(row=>projectedActual(state,row,teams));
 const capacityOverride=state.fte.capacityOverrides.find(row=>row.memberId===memberId&&row.weekStart===weekStart)??null;
 const capacityRequests=state.fte.capacityRequests.filter(row=>row.memberId===memberId&&row.weekStart===weekStart).map(clone);
 const planRequests=state.fte.planRequests.filter(row=>row.memberId===memberId&&row.weekStart===weekStart).map(clone);
 const weekSheet=state.fte.weekSheets.find(row=>row.memberId===memberId&&row.weekStart===weekStart)??null;
 const reopenWindows=state.fte.reopenWindows.filter(row=>row.memberId===memberId&&row.weekStart===weekStart).map(clone);
 const eligibleTasks=state.tasks.filter(row=>(row.ownerId===memberId||state.fte.supporters.some(link=>link.taskId===row.id&&link.memberId===memberId&&link.active))&&(!enforced||admin||canReadTask(state,scope,row))).map(row=>{const schedule=taskScheduleView(state,row.id);return {id:row.id,title:row.title,workType:row.workType,ownerId:row.ownerId,status:row.status,workFinishedDate:schedule.latestDelivery?.workFinishedDate??'',dimensions:dimensions(state,row.id,teams)};});
 return {member:publicMember(target),weekStart,summary,eligibleTasks,planAllocations,actualEntries,capacityOverride:capacityOverride?clone(capacityOverride):null,capacityRequests,planRequests,weekSheet:weekSheet?clone(weekSheet):null,reopenWindows};
}

export function fteTaskDetail(state:State,actor:Member,taskId:string,actorScope?:ActorScope){
 const target=task(state,taskId),teams=workstreamTeams(state),scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state);
 const supporterIds=state.fte.supporters.filter(row=>row.taskId===taskId&&row.active).map(row=>row.memberId);
 const participantIds=new Set([target.ownerId,...supporterIds]);
 const privileged=enforced?canManageTask(state,scope,target,'fte.review')||actor.id===target.ownerId:actor.role==='PM'||actor.id===target.ownerId;
 if(enforced&&!canReadTask(state,scope,target))fail('FORBIDDEN','คุณไม่มีสิทธิ์ดูรายละเอียด FTE ของงานนี้',403);
 if(!privileged&&!participantIds.has(actor.id))fail('FORBIDDEN','คุณไม่มีสิทธิ์ดูรายละเอียด FTE ของงานนี้',403);
 const visibleIds=privileged?participantIds:new Set([actor.id]);
 const planAllocations=state.fte.planAllocations.filter(row=>row.taskId===taskId&&visibleIds.has(row.memberId)).map(row=>projectedPlan(state,row,teams));
 const actualEntries=state.fte.actualEntries.filter(row=>row.taskId===taskId&&visibleIds.has(row.memberId)).map(row=>projectedActual(state,row,teams));
 const participantEffort=[...visibleIds].map(memberId=>{
  const value=member(state,memberId);
  return {memberId,memberName:value.name,plan:state.fte.planAllocations.filter(row=>row.taskId===taskId&&row.memberId===memberId).reduce((sum,row)=>sum+row.plannedHours,0),actual:state.fte.actualEntries.filter(row=>row.taskId===taskId&&row.memberId===memberId).reduce((sum,row)=>sum+row.actualHours,0)};
 });
 return {task:{id:target.id,title:target.title,ownerId:target.ownerId,workType:target.workType,estimatedHours:target.estimatedHours,projectId:target.projectId,workstreamId:target.workstream,teamId:teams.get(target.workstream)??''},schedule:taskScheduleView(state,taskId),summary:taskEffortSummary(state,taskId),supporters:supporterIds.map(id=>{const value=member(state,id);return {id:value.id,name:value.name};}),participantEffort,planAllocations,actualEntries};
}

function safeReview(state:State,row:State['fte']['ownerReviews'][number]){
 const target=task(state,row.taskId),value=member(state,row.memberId);
 return {id:row.id,memberId:row.memberId,memberName:value.name,weekStart:row.weekStart,taskId:row.taskId,taskTitle:target.title,ownerId:row.ownerId,status:row.status,reviewedSubmissionVersion:row.reviewedSubmissionVersion,comment:row.comment,decidedAt:row.decidedAt,version:row.version};
}
export function fteReviewQueue(state:State,actor:Member,weekStart:string,actorScope?:ActorScope){
 validWeekStart(weekStart);const scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state),admin=workspaceAdmin(scope);
 const ownerReviews=state.fte.ownerReviews.filter(row=>{
  if(row.weekStart!==weekStart)return false;if(row.ownerId===actor.id)return true;if(!enforced)return actor.role==='PM';
  const target=state.tasks.find(task=>task.id===row.taskId);return Boolean(target&&canManageTask(state,scope,target,'fte.review'));
 }).map(row=>safeReview(state,row));
 const pmFinal=(enforced?admin:actor.role==='PM')?state.fte.weekSheets.filter(row=>row.weekStart===weekStart&&row.status==='READY_FOR_PM').map(row=>({...clone(row),memberName:member(state,row.memberId).name})):[];
 return {weekStart,ownerReviews,pmFinal};
}

export function fteRequests(state:State,actor:Member,weekStart:string,actorScope?:ActorScope){
 validWeekStart(weekStart);const scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state),admin=workspaceAdmin(scope);
 const capacityRequests=state.fte.capacityRequests.filter(row=>row.weekStart===weekStart&&(row.memberId===actor.id||((enforced?admin:actor.role==='PM')&&row.status==='REQUESTED'))).map(clone);
 const planRequests=state.fte.planRequests.filter(row=>{
  if(row.weekStart!==weekStart)return false;
  if(row.memberId===actor.id)return true;
  if(row.status!=='REQUESTED'||!row.taskId)return enforced?false:actor.role==='PM';
  const target=state.tasks.find(task=>task.id===row.taskId);if(!target)return false;
  return enforced?canManageTask(state,scope,target,'fte.review'):actor.role==='PM'||target.ownerId===actor.id;
 }).map(clone);
 return {weekStart,capacityRequests,planRequests};
}
