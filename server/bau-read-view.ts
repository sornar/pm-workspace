import {actorScope,canManageTask,canReadMember,canReadProject,canReadTask,projectTeamIds} from '../src/domain/access.ts';
import {activeActor} from '../src/domain/engine.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {getCalendar} from '../src/domain/work-calendar.ts';
import {DomainError,fail} from '../src/domain/validation.ts';
import type {State} from '../src/domain/model.ts';
import type {BauSchedule,BauScheduleDefinition,BauTaskTemplate} from '../src/domain/bau-model.ts';
import type {BauBlockedReason,BauScheduleCard,BauScheduleDetail,BauEditorContext,BauPreviewPage,BauPreviewRow} from '../src/domain/bau-view.ts';
import type {BauSnapshot} from './bau-service.ts';
import type {BauScheduleOccurrence} from './bau-schedule-preview.ts';
import {bauReferencesVisible,validateBauSchedule} from './bau-validation.ts';

const copyTask=(task:BauTaskTemplate):BauTaskTemplate=>({title:task.title,description:task.description,
 workstream:task.workstream,projectId:task.projectId,ownerId:task.ownerId,priority:task.priority,
 estimatedHours:task.estimatedHours,requiresReview:task.requiresReview});
export const bauDefinition=(source:BauScheduleDefinition,task=source.task):BauScheduleDefinition=>({
 id:source.id,teamId:source.teamId,ownerId:source.ownerId,task:copyTask(task),
 rule:structuredClone(source.rule),dueRule:structuredClone(source.dueRule),
});
function referenceReasons(state:State,actorId:string,source:BauSchedule,task=source.task):BauBlockedReason[]{
 if(!bauReferencesVisible(state,actorId,source,task))return ['HIDDEN_REFERENCE'];
 try{validateBauSchedule(state,bauDefinition(source,task),actorId);return [];}
 catch(error){if(error instanceof DomainError)return ['REFERENCE_UNAVAILABLE'];throw error;}
}
function mayCreate(state:State,actorId:string,source:BauSchedule,task:BauTaskTemplate,manages:boolean):boolean {
 const scope=actorScope(state.access,activeActor(state,actorId));
 return (manages||source.ownerId===actorId)&&(canManageTask(state,scope,task)||task.ownerId===actorId&&!task.requiresReview);
}

export function bauCard(draft:BauSnapshot,source:BauSchedule,actorId:string,manages:boolean):BauScheduleCard {
 const state=draft.state,scope=actorScope(state.access,activeActor(state,actorId));
 const owner=state.members.find(row=>row.id===source.ownerId&&canReadMember(state,scope,row.id));
 const taskOwner=state.members.find(row=>row.id===source.task.ownerId&&canReadMember(state,scope,row.id));
 const stream=getWorkstreams(state).find(row=>row.id===source.task.workstream&&canReadTask(state,scope,{workstream:row.id}));
 const blockedReasons=referenceReasons(state,actorId,source);
 return {id:source.id,teamId:source.teamId,title:source.task.title,status:source.status,version:source.version,
  ownerId:owner?.id??null,ownerName:owner?.name??null,taskOwnerId:taskOwner?.id??null,
  workstream:stream?.id??null,workstreamName:stream?.name??null,
  capabilities:{manage:manages,confirm:source.status==='ACTIVE'&&!blockedReasons.length&&mayCreate(state,actorId,source,source.task,manages)},
  sourceState:blockedReasons.length?'BLOCKED':'AVAILABLE',blockedReasons};
}
export function bauDetail(draft:BauSnapshot,source:BauSchedule,actorId:string,manages:boolean,now:string):BauScheduleDetail {
 const state=draft.state,scope=actorScope(state.access,activeActor(state,actorId));
 const safe=(task:BauTaskTemplate)=>bauReferencesVisible(state,actorId,source,task)?copyTask(task):null;
 return {...bauCard(draft,source,actorId,manages),checkedAt:now,calendarVersion:getCalendar(state).version,
  definition:bauReferencesVisible(state,actorId,source)?bauDefinition(source):null,
  segments:source.segments.map(segment=>({effectiveFrom:segment.effectiveFrom,version:segment.version,
   rule:structuredClone(segment.rule),dueRule:structuredClone(segment.dueRule),task:safe(segment.task),
   ...(segment.retainedDates?{retainedDates:[...segment.retainedDates]}:{})})),
  overrides:Object.entries(draft.ledger.overrides).flatMap(([key,override])=>{
   const [scheduleId,originalRecurrenceId]=JSON.parse(key) as [string,string];
   if(scheduleId!==source.id)return [];
   return [{originalRecurrenceId,reason:override.reason,
    ...(override.startDate!==undefined?{startDate:override.startDate}:{}),
    ...(override.dueDate!==undefined?{dueDate:override.dueDate}:{}),
    ...(override.title!==undefined?{title:override.title}:{}),
    ...(override.skipped!==undefined?{skipped:override.skipped}:{}),
    ...(override.ownerId!==undefined?{ownerId:canReadMember(state,scope,override.ownerId)?override.ownerId:null}:{})}];
  }).sort((a,b)=>a.originalRecurrenceId.localeCompare(b.originalRecurrenceId)),
  createdAt:source.createdAt,updatedAt:source.updatedAt};
}
export function bauEditorContext(draft:BauSnapshot,actorId:string,teamId:string,manages:boolean,now:string):BauEditorContext {
 const state=draft.state,scope=actorScope(state.access,activeActor(state,actorId)),enforced=state.access?.cutover?.mode==='ENFORCED';
 return {checkedAt:now,sourceState:'AVAILABLE',teamId,calendarVersion:getCalendar(state).version,capabilities:{manage:manages},
  owners:state.members.filter(member=>{
   if(!member.active||!canReadMember(state,scope,member.id))return false;
   const ownerScope=actorScope(state.access,member);
   return !enforced||ownerScope.workspaceRole==='WORKSPACE_ADMIN'||ownerScope.visibleTeamIds.has(teamId);
  }).map(({id,name})=>({id,name})).sort((a,b)=>a.id.localeCompare(b.id)),
  workstreams:getWorkstreams(state).filter(row=>row.active!==false&&row.teamId===teamId)
   .map(({id,name,teamId})=>({id,name,teamId})).sort((a,b)=>a.id.localeCompare(b.id)),
  projects:state.projects.filter(row=>!row.archived&&canReadProject(state,scope,row)&&(!enforced||projectTeamIds(state,row.id).includes(teamId)))
   .map(({id,title})=>({id,title})).sort((a,b)=>a.id.localeCompare(b.id))};
}
export function bauRows(draft:BauSnapshot,source:BauSchedule,actorId:string,manages:boolean,
 raw:{items:BauScheduleOccurrence[];hasMore:boolean;nextCursor:string|null},now:string,previewOnly=false):BauPreviewPage {
 const state=draft.state,scope=actorScope(state.access,activeActor(state,actorId));
 const starts=new Map<string,number>();
 for(const row of raw.items)starts.set(row.startDate,(starts.get(row.startDate)??0)+1);
 const items:BauPreviewRow[]=raw.items.map(row=>{
  const blockedReasons=referenceReasons(state,actorId,source,row.task);
  const hasReferenceProblem=blockedReasons.length>0;
  if(source.status!=='ACTIVE')blockedReasons.push('SCHEDULE_NOT_ACTIVE');
  if(row.status==='FUTURE')blockedReasons.push('FUTURE');
  if(row.status==='SKIPPED')blockedReasons.push('SKIPPED');
  if(row.status==='GENERATED')blockedReasons.push('GENERATED');
  if(row.status==='OVERDUE_UNCREATED'&&!manages)blockedReasons.push('MANAGER_REQUIRED');
  if(!mayCreate(state,actorId,source,row.task,manages))blockedReasons.push('SELF_OWNER_REQUIRED');
  if(previewOnly)blockedReasons.push('DRAFT_PREVIEW');
  const visible=bauReferencesVisible(state,actorId,source,row.task);
  let taskId=row.taskId;
  if(taskId){
   const task=state.tasks.find(item=>item.id===taskId);
   if(!task)fail('STATE_DATA','Generated Task mapping missing.',503);
   if(!canReadTask(state,scope,task))taskId=undefined;
  }
  const owner=state.members.find(member=>member.id===row.task.ownerId&&canReadMember(state,scope,member.id));
  return {...row,task:visible?copyTask(row.task):null,taskId,ownerName:owner?.name??null,
   canConfirm:row.canConfirm&&!hasReferenceProblem&&!blockedReasons.length,blockedReasons,
   sameStartCount:starts.get(row.startDate)??1};
 });
 let openPrior=0;
 for(const occurrence of Object.values(draft.ledger.occurrences).filter(row=>row.scheduleId===source.id)){
  const task=state.tasks.find(row=>row.id===occurrence.taskId);
  if(!task)fail('STATE_DATA','Generated Task mapping missing.',503);
  if(canReadTask(state,scope,task)&&task.status!=='DONE'&&task.status!=='CANCELLED')openPrior++;
 }
 return {checkedAt:now,sourceState:previewOnly?'DRAFT_PREVIEW':referenceReasons(state,actorId,source).length||items.some(row=>row.blockedReasons.some(reason=>reason==='REFERENCE_UNAVAILABLE'||reason==='HIDDEN_REFERENCE'))?'BLOCKED':'AVAILABLE',
  calendarVersion:getCalendar(state).version,items,hasMore:raw.hasMore,nextCursor:raw.nextCursor,
  summary:{scope:'PAGE',ready:items.filter(row=>row.canConfirm&&row.status==='ELIGIBLE').length,
   overdue:items.filter(row=>row.status==='OVERDUE_UNCREATED').length,
   alreadyCreated:items.filter(row=>row.status==='GENERATED'&&row.taskId).length,
   blocked:items.filter(row=>!row.canConfirm&&row.status!=='GENERATED').length,
   openPrior,openPriorScope:'VISIBLE_SCHEDULE'}};
}
