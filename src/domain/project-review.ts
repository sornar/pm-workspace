import type {State} from './model.ts';
import {accessEnforced,can,canManageProject,canManageTask,canReadMember,canReadProject,canReadTask,projectTeamIds,taskTeamId,workspaceAdmin,type ActorScope} from './access.ts';
import {addDays,bangkokDate,isOpen,projectTracking} from './selectors.ts';
import {bangkokWeekStart} from './fte-calculations.ts';
import {getGovernance} from './governance.ts';
import {planningData} from './planning-selectors.ts';
import {taskScheduleDocument} from './task-schedule.ts';
import {actionCenter} from './action-center.ts';
import {dateOnly,fail,identifier} from './validation.ts';
import type {KpiRow} from '../../server/kpi-store.ts';

export interface SourceState {status:'ready'|'unavailable';checkedAt:string;window?:{from:string;to:string};}
export interface ProjectReviewQuery {projectId:string;weekStart:string;teamId?:string;}
export interface ProjectReviewItem {
 id:string;sourceKind:'TASK'|'DUE_CHANGE'|'GOVERNANCE'|'FTE'|'PROJECT_PLAN';sourceId:string;
 title:string;reasons:string[];ownerId?:string;ownerName?:string;requesterId?:string;requesterName?:string;
 dueDate?:string;sourceUpdatedAt?:string;canAct:boolean;href:string;
}
export interface ProjectReviewPage {
 query:ProjectReviewQuery;project:{id:string;title:string;archived:boolean;ownerId?:string;ownerName?:string};
 weekStart:string;latestStateCheckedAt:string;
 facts:Pick<ReturnType<typeof projectTracking>,'total'|'done'|'open'|'blocked'|'overdue'|'review'|'unscheduled'|'progress'>;
 weeklyHours:{plannedHours:number;actualHours:number;planEntryCount:number;actualEntryCount:number}|null;
 items:ProjectReviewItem[];
 sources:{pm:SourceState;fte:SourceState;outcomes:SourceState};
 outcomes:Array<{id:number;title:string;href:string}>|null;
}
export interface ProjectReviewSourceInput {fteAvailable?:boolean;kpis?:readonly KpiRow[];kpiCheckedAt?:string;}

export function normalizeProjectReviewQuery(params:URLSearchParams):ProjectReviewQuery {
 const allowed=['project','weekStart','team'];
 for(const key of params.keys())if(!allowed.includes(key)||params.getAll(key).length!==1)fail('VALIDATION','Invalid project review query parameter.');
 const projectId=identifier(params.get('project')),weekStart=dateOnly(params.get('weekStart'));
 if(!weekStart||bangkokWeekStart(weekStart)!==weekStart)fail('VALIDATION','Choose a Monday for the FTE week.');
 const team=params.get('team');
 return {projectId,weekStart,...(team?{teamId:identifier(team)}:{})};
}

/** Latest permitted facts, never a reconstruction of historical Task state. */
export function projectReview(state:State,scope:ActorScope,query:ProjectReviewQuery,now:Date,source:ProjectReviewSourceInput={}):ProjectReviewPage {
 const normalized=normalizeProjectReviewQuery(new URLSearchParams({project:query.projectId,weekStart:query.weekStart,...(query.teamId?{team:query.teamId}:{})}));
 const actor=state.members.find(member=>member.id===scope.memberId&&member.active);
 if(!actor)fail('FORBIDDEN','Member access is not active.',403);
 const project=state.projects.find(row=>row.id===normalized.projectId);
 if(!project||!canReadProject(state,scope,project))fail('NOT_FOUND','Project unavailable in this scope.',404);
 const enforced=accessEnforced(state),admin=workspaceAdmin(scope),teamId=normalized.teamId;
 if(teamId&&((enforced&&!admin&&!scope.visibleTeamIds.has(teamId))||!projectTeamIds(state,project.id).includes(teamId)))fail('FORBIDDEN','Team unavailable for this project.',403);
 const rows=state.tasks.filter(task=>task.projectId===project.id&&canReadTask(state,scope,task)&&(!teamId||taskTeamId(state,task)===teamId));
 const byId=new Map(rows.map(task=>[task.id,task])),today=bangkokDate(now),checkedAt=now.toISOString();
 const owner=(id:string,role:'owner'|'requester'='owner')=>{
  const member=state.members.find(row=>row.id===id);
  return member&&canReadMember(state,scope,id)?(role==='owner'?{ownerId:id,ownerName:member.name}:{requesterId:id,requesterName:member.name}):{};
 };
 const items:ProjectReviewItem[]=[];
 for(const task of rows){
  if(!isOpen(task))continue;
  const delivery=taskScheduleDocument(state,task.id)?.deliveries.at(-1),reasons:string[]=[];
  if(task.status==='BLOCKED')reasons.push('BLOCKED');
  if(task.dueDate&&task.dueDate<today)reasons.push('OVERDUE');
  if(task.status==='IN_REVIEW')reasons.push('IN_REVIEW');
  if(delivery?.status==='RETURNED')reasons.push('RETURNED');
  if(reasons.length)items.push({id:'task:'+task.id,sourceKind:'TASK',sourceId:task.id,title:task.title,reasons,...owner(task.ownerId),dueDate:task.dueDate||undefined,sourceUpdatedAt:task.updatedAt,
   canAct:!project.archived&&(task.status==='IN_REVIEW'?canManageTask(state,scope,task,'task.review'):task.ownerId===actor.id||canManageTask(state,scope,task)),
   href:(task.status==='IN_REVIEW'&&canManageTask(state,scope,task,'task.review')?'/reviews?task=':'/tasks?task=')+encodeURIComponent(task.id)});
  for(const request of taskScheduleDocument(state,task.id)?.dueChanges??[])if(request.status==='REQUESTED')items.push({
   id:'due-change:'+request.id,sourceKind:'DUE_CHANGE',sourceId:request.id,title:task.title,reasons:['DUE_CHANGE_REQUEST'],...owner(task.ownerId),...owner(request.requestedBy,'requester'),dueDate:task.dueDate||undefined,sourceUpdatedAt:request.requestedAt,
   canAct:!project.archived&&canManageTask(state,scope,task,'task.review'),href:'/tasks?task='+encodeURIComponent(task.id)
  });
 }
 const mayManageProject=enforced?canManageProject(state,scope,project):actor.role==='PM';
 for(const row of getGovernance(state))if(row.projectId===project.id&&((row.kind==='RISK'&&row.status!=='CLOSED')||(row.kind==='DECISION'&&row.outcome==='PROPOSED'))){
  items.push({id:'governance:'+row.id,sourceKind:'GOVERNANCE',sourceId:row.id,title:row.title,reasons:[row.kind==='DECISION'?'DECISION_PROPOSED':row.status==='MONITORING'?'RISK_MONITORING':'RISK_OPEN'],...owner(row.ownerId),dueDate:row.dueDate||undefined,sourceUpdatedAt:row.updatedAt,
   canAct:!project.archived&&(mayManageProject||(row.kind==='RISK'&&row.ownerId===actor.id)),href:'/governance?record='+encodeURIComponent(row.id)});
 }
 for(const plan of planningData(state,actor.id,admin,scope).plans)if(plan.projectId===project.id&&plan.status==='SUBMITTED'&&(!teamId||plan.teamId===teamId))items.push({
  id:'project-plan:'+plan.id,sourceKind:'PROJECT_PLAN',sourceId:plan.id,title:plan.title,reasons:['PROJECT_PLAN_SUBMITTED'],...owner(plan.ownerId),...owner(plan.createdBy,'requester'),dueDate:plan.dueDate||undefined,sourceUpdatedAt:plan.updatedAt,
  canAct:!project.archived&&(admin||can(scope,'planning.manage',plan.teamId)),href:'/projects?section=plans&plan='+encodeURIComponent(plan.id)
 });
 const fteAvailable=source.fteAvailable!==false;
 if(fteAvailable){
  const actions=actionCenter(state,actor,checkedAt,{category:'fte',limit:Number.MAX_SAFE_INTEGER},scope);
  for(const action of actions.items){
   const request=action.kind==='FTE_PLAN_REQUEST'?state.fte.planRequests.find(row=>row.id===action.entityId&&row.weekStart===normalized.weekStart):undefined;
   const review=action.kind==='FTE_OWNER_REVIEW'?state.fte.ownerReviews.find(row=>row.id===action.entityId&&row.weekStart===normalized.weekStart):undefined;
   if((!request&&!review)||!action.taskId||!byId.has(action.taskId))continue;
   items.push({id:'fte:'+action.kind+':'+action.entityId,sourceKind:'FTE',sourceId:action.entityId,title:byId.get(action.taskId)!.title,reasons:[action.kind],...owner(action.ownerId??''),...(request?owner(request.requestedBy,'requester'):{}),sourceUpdatedAt:action.createdAt,canAct:!project.archived,href:action.href});
  }
 }
 const planRows=fteAvailable?state.fte.planAllocations.filter(row=>row.weekStart===normalized.weekStart&&byId.has(row.taskId)):[];
 const actualRows=fteAvailable?state.fte.actualEntries.filter(row=>bangkokWeekStart(row.workDate)===normalized.weekStart&&byId.has(row.taskId)):[];
 const linkedIds=new Set((state.outcomeLinks??[]).filter(link=>(link.targetKind==='project'&&link.targetId===project.id)||(link.targetKind==='task'&&byId.has(link.targetId))).map(link=>link.kpiId));
 const outcomes=source.kpis===undefined?null:source.kpis.filter(row=>linkedIds.has(row.id)&&(!enforced||admin||scope.visibleTeamIds.has(row.team_id))&&(!teamId||row.team_id===teamId)).map(row=>({id:row.id,title:typeof row.name==='string'?row.name:'',href:'/kpi?kpi='+encodeURIComponent(String(row.id))}));
 const {nextTask:ignored,...facts}=projectTracking(project.id,rows,now);void ignored;
 return {
  query:normalized,project:{id:project.id,title:project.title,archived:project.archived,...owner(project.ownerId)},weekStart:normalized.weekStart,latestStateCheckedAt:checkedAt,facts,
  weeklyHours:fteAvailable?{plannedHours:planRows.reduce((sum,row)=>sum+row.plannedHours,0),actualHours:actualRows.reduce((sum,row)=>sum+row.actualHours,0),planEntryCount:planRows.length,actualEntryCount:actualRows.length}:null,
  items:items.sort((a,b)=>a.id.localeCompare(b.id)),
  sources:{pm:{status:'ready',checkedAt},fte:{status:fteAvailable?'ready':'unavailable',checkedAt,window:{from:normalized.weekStart,to:addDays(normalized.weekStart,6)}},outcomes:{status:outcomes===null?'unavailable':'ready',checkedAt:source.kpiCheckedAt??checkedAt}},outcomes
 };
}
