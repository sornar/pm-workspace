import type {Member,State,Task} from './model.ts';
import {getGovernance} from './governance.ts';
import {signupStatus} from './registration.ts';
import {taskScheduleDocument} from './task-schedule.ts';
import {bangkokDate} from './selectors.ts';
import {getWorkstreams} from './workstreams.ts';
import {fail} from './validation.ts';
import {actorScope as deriveActorScope,accessEnforced,can,canManageProject,canReadMember,workspaceAdmin,type ActorScope} from './access.ts';

export type ActionCategory='task'|'fte'|'governance'|'access';
export type ActionKind=
 |'TASK_OVERDUE'|'TASK_BLOCKED'|'TASK_REVIEW'|'TASK_REWORK'|'DUE_CHANGE_REVIEW'
 |'FTE_CAPACITY_REQUEST'|'FTE_PLAN_REQUEST'|'FTE_OWNER_REVIEW'|'FTE_WEEK_CLOSE'
 |'GOVERNANCE_DECISION'|'SIGNUP_REVIEW'|'PROVISIONING_DEPROVISION_BLOCKED';
export type ActionSeverity='ATTENTION'|'URGENT';
export interface ActionItem {
 id:string;kind:ActionKind;category:ActionCategory;severity:ActionSeverity;
 title:string;summary:string;entityId:string;ownerId?:string;projectId?:string;taskId?:string;
 createdAt?:string;dueDate?:string;ageDays?:number;href:string;
}
export interface ActionPage {
 items:ActionItem[];nextCursor:string|null;
 counts:{all:number;task:number;fte:number;governance:number;access:number};
}

const stableId=(kind:ActionKind,entityId:string,requestId='')=>['action',kind,entityId,requestId].filter(Boolean).join(':');
const taskAttention=(state:State,task:Task,actor:Member,today:string,mayReview=false):ActionKind|null=>{
 if(task.status==='IN_REVIEW')return mayReview?'TASK_REVIEW':null;
 if(task.status==='BLOCKED')return 'TASK_BLOCKED';
 if(task.ownerId===actor.id&&!['DONE','CANCELLED'].includes(task.status)&&taskScheduleDocument(state,task.id)?.deliveries.at(-1)?.status==='RETURNED')return 'TASK_REWORK';
 return task.status!=='DONE'&&task.status!=='CANCELLED'&&Boolean(task.dueDate&&task.dueDate<today)?'TASK_OVERDUE':null;
};
const reviewKinds=new Set<ActionKind>(['TASK_REVIEW','DUE_CHANGE_REVIEW','FTE_CAPACITY_REQUEST','FTE_PLAN_REQUEST','FTE_OWNER_REVIEW','FTE_WEEK_CLOSE','GOVERNANCE_DECISION','SIGNUP_REVIEW']);
const actionRank=(item:ActionItem)=>item.severity==='URGENT'?0:reviewKinds.has(item.kind)?1:2;
const actionDate=(item:ActionItem)=>actionRank(item)===0?(item.dueDate??'9999-12-31'):(item.createdAt??item.dueDate??'9999-12-31');
const qs=(value:string)=>encodeURIComponent(value);
const daysOld=(value:string,now:Date)=>value?Math.max(0,Math.floor((now.getTime()-Date.parse(value))/86_400_000)):undefined;

export function actionCenter(
 state:State,
 actor:Member,
 now:string,
 query:{category?:ActionCategory;limit:number;cursor?:string},
 actorScope?:ActorScope
):ActionPage {
 const scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state),when=new Date(now),today=bangkokDate(when),actions:ActionItem[]=[];
 const taskById=new Map(state.tasks.map(task=>[task.id,task])),teamByWorkstream=new Map(getWorkstreams(state).map(row=>[row.id,row.teamId]));
 const taskTeam=(task:Pick<Task,'workstream'>)=>teamByWorkstream.get(task.workstream)??'';
 const mayReadTask=(task:Pick<Task,'workstream'>)=>!enforced||workspaceAdmin(scope)||Boolean(taskTeam(task)&&scope.visibleTeamIds.has(taskTeam(task)));
 const mayManageTask=(task:Pick<Task,'workstream'>,capability:'task.manage'|'task.review'|'fte.review')=>!enforced?actor.role==='PM':Boolean(taskTeam(task)&&can(scope,capability,taskTeam(task)));
 const push=(item:Omit<ActionItem,'severity'>)=>{
  const dueTask=item.taskId?taskById.get(item.taskId):undefined;
  actions.push({...item,severity:dueTask?.dueDate&&dueTask.dueDate<today?'URGENT':'ATTENTION'});
 };
 const memberReviewer=(memberId:string)=>!enforced?actor.role==='PM':workspaceAdmin(scope)||Boolean(canReadMember(state,scope,memberId)&&(state.access?.teamMemberships??[]).some(row=>row.active&&row.memberId===memberId&&can(scope,'fte.review',row.teamId)));

 for(const task of state.tasks){
  const manager=mayManageTask(task,'task.manage'),reviewer=mayManageTask(task,'task.review');
  if(!mayReadTask(task))continue;
  if(!manager&&task.ownerId!==actor.id)continue;
  const kind=taskAttention(state,task,actor,today,reviewer);if(!kind)continue;
  const delivery=taskScheduleDocument(state,task.id)?.deliveries.at(-1);
  const createdAt=kind==='TASK_REWORK'?delivery?.returnedAt:kind==='TASK_REVIEW'?(delivery?.submittedAt||task.updatedAt):task.updatedAt;
  push({id:stableId(kind,task.id,kind==='TASK_REWORK'?delivery?.id:''),kind,category:'task',title:task.title,summary:kind==='TASK_REVIEW'?'Task is waiting for review':kind==='TASK_REWORK'?'Returned task needs rework':kind==='TASK_BLOCKED'?'Task is blocked':'Task is overdue',entityId:task.id,ownerId:task.ownerId,projectId:task.projectId||undefined,taskId:task.id,createdAt:createdAt||undefined,dueDate:task.dueDate||undefined,href:(kind==='TASK_REVIEW'?'/reviews?task=':'/tasks?task=')+qs(task.id)});
 }

 for(const task of state.tasks){
  const reviewer=mayManageTask(task,'task.review');if(!reviewer)continue;
  const request=taskScheduleDocument(state,task.id)?.dueChanges.find(row=>row.status==='REQUESTED');if(!request)continue;
  push({id:stableId('DUE_CHANGE_REVIEW',task.id,request.id),kind:'DUE_CHANGE_REVIEW',category:'task',title:task.title,summary:'Due change request is waiting for review',entityId:request.id,ownerId:task.ownerId,projectId:task.projectId||undefined,taskId:task.id,createdAt:request.requestedAt,dueDate:task.dueDate||undefined,ageDays:daysOld(request.requestedAt,when),href:'/tasks?task='+qs(task.id)});
 }

 for(const request of state.fte.capacityRequests)if(request.status==='REQUESTED'&&memberReviewer(request.memberId))push({
  id:stableId('FTE_CAPACITY_REQUEST',request.memberId,request.id),kind:'FTE_CAPACITY_REQUEST',category:'fte',title:'Capacity adjustment',summary:'Capacity request is waiting for review',entityId:request.id,ownerId:request.memberId,createdAt:request.requestedAt,ageDays:daysOld(request.requestedAt,when),href:'/fte?section=requests&week='+qs(request.weekStart)
 });

 for(const request of state.fte.planRequests)if(request.status==='REQUESTED'){
  const task=taskById.get(request.taskId);
  const manager=task?mayManageTask(task,'fte.review'):(!enforced?actor.role==='PM':workspaceAdmin(scope));
  const actionable=manager||Boolean(task&&task.ownerId===actor.id&&request.requestedBy!==actor.id);
  if(actionable)push({id:stableId('FTE_PLAN_REQUEST',request.taskId||request.memberId,request.id),kind:'FTE_PLAN_REQUEST',category:'fte',title:task?.title??'Plan adjustment',summary:'FTE plan request is waiting for review',entityId:request.id,ownerId:task?.ownerId,taskId:task?.id,createdAt:request.requestedAt,ageDays:daysOld(request.requestedAt,when),href:'/fte?section=requests&week='+qs(request.weekStart)});
 }

 for(const review of state.fte.ownerReviews){
  const task=taskById.get(review.taskId),manager=task?mayManageTask(task,'fte.review'):(!enforced?actor.role==='PM':false);
  const actionable=review.status==='PENDING'&&review.ownerId===actor.id||manager&&review.status==='RETURNED';
  if(!actionable)continue;
  push({id:stableId('FTE_OWNER_REVIEW',review.taskId,review.id),kind:'FTE_OWNER_REVIEW',category:'fte',title:task?.title??'Owner review',summary:review.status==='RETURNED'?'Returned FTE review needs intervention':'FTE actual is waiting for owner review',entityId:review.id,ownerId:review.ownerId,taskId:review.taskId,createdAt:review.decidedAt||undefined,href:'/fte?section=reviews&week='+qs(review.weekStart)});
 }

 if(enforced?workspaceAdmin(scope):actor.role==='PM')for(const sheet of state.fte.weekSheets)if(sheet.status==='READY_FOR_PM')push({
  id:stableId('FTE_WEEK_CLOSE',sheet.memberId,sheet.weekStart),kind:'FTE_WEEK_CLOSE',category:'fte',title:'Weekly FTE close',summary:'Weekly actual is ready for PM review',entityId:sheet.memberId,ownerId:sheet.memberId,createdAt:sheet.submittedAt||undefined,href:'/fte?section=reviews&week='+qs(sheet.weekStart)
 });

 for(const row of getGovernance(state))if(row.kind==='DECISION'&&row.outcome==='PROPOSED'){
  const project=state.projects.find(item=>item.id===row.projectId),mayDecide=enforced?Boolean(project&&canManageProject(state,scope,project)):actor.role==='PM';if(!mayDecide)continue;
  push({id:stableId('GOVERNANCE_DECISION',row.id),kind:'GOVERNANCE_DECISION',category:'governance',title:row.title,summary:'Decision is waiting for approval',entityId:row.id,ownerId:row.ownerId,projectId:row.projectId||undefined,createdAt:row.createdAt,dueDate:row.dueDate||undefined,ageDays:daysOld(row.createdAt,when),href:'/governance?record='+qs(row.id)});
 }

 if(enforced?workspaceAdmin(scope):actor.role==='PM')for(const member of state.members)if(signupStatus(state,member.id)==='pending')push({
  id:stableId('SIGNUP_REVIEW',member.id),kind:'SIGNUP_REVIEW',category:'access',title:member.name,summary:'Signup is waiting for review',entityId:member.id,createdAt:member.createdAt,ageDays:daysOld(member.createdAt,when),href:'/team?member='+qs(member.id)
 });

 if(workspaceAdmin(scope))for(const request of state.provisioning?.deprovisions??[])if(request.status==='BLOCKED'){
  const member=state.members.find(row=>row.id===request.memberId),blockers=request.blockers.map(row=>row.kind).join(', ');
  push({id:stableId('PROVISIONING_DEPROVISION_BLOCKED',request.id),kind:'PROVISIONING_DEPROVISION_BLOCKED',category:'access',title:member?.name??'Provisioned member',summary:`Deprovision is blocked${blockers?` by ${blockers}`:''}`,entityId:request.id,ownerId:request.memberId,createdAt:request.updatedAt,ageDays:daysOld(request.updatedAt,when),href:'/settings#provisioning'});
 }

 const counts={all:actions.length,task:actions.filter(x=>x.category==='task').length,fte:actions.filter(x=>x.category==='fte').length,governance:actions.filter(x=>x.category==='governance').length,access:actions.filter(x=>x.category==='access').length};
 const filtered=actions.filter(item=>!query.category||item.category===query.category).sort((a,b)=>actionRank(a)-actionRank(b)||actionDate(a).localeCompare(actionDate(b))||a.id.localeCompare(b.id));
 let start=0;
 if(query.cursor){const index=filtered.findIndex(item=>item.id===query.cursor);if(index<0)fail('VALIDATION','Invalid action cursor.');start=index+1;}
 const items=filtered.slice(start,start+query.limit),next=start+items.length<filtered.length&&items.length?items.at(-1)!.id:null;
 return {items,nextCursor:next,counts};
}
