import {randomUUID} from 'node:crypto';
import type {Member,State,Task,CommandResult} from './model.ts';
import type {TaskScheduleCommand,TaskScheduleDocument,TaskScheduleView,DueChangeRequest,TaskDeliveryAttempt,WorkStartedSource} from './task-schedule-model.ts';
import {DUE_CHANGE_REASONS} from './task-schedule-model.ts';
import {materializeCurrent,setCurrent} from './current-state.ts';
import {bangkokDate} from './selectors.ts';
import {getCalendar,workingDayDelta} from './work-calendar.ts';
import {fail} from './validation.ts';
import {accessEnforced,actorScope as deriveActorScope,canManageTask,canWriteVisibleTask,type ActorScope} from './access.ts';

const uid=(prefix:string)=>`${prefix}_${randomUUID()}`;
const closedForSchedule=(task:Task)=>['IN_REVIEW','DONE','CANCELLED'].includes(task.status);
const validDate=(value:string,optional=false)=>{if(value===''&&optional)return true;if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const parsed=new Date(value+'T00:00:00Z');return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;};
const validTimestamp=(value:string,optional=false)=>value===''&&optional||/^(?:\d{4}-\d{2}-\d{2})T/.test(value)&&Number.isFinite(Date.parse(value));

export function isTaskScheduleCommand(command:{type:string}):command is TaskScheduleCommand {
 return ['REQUEST_TASK_DUE_CHANGE','DECIDE_TASK_DUE_CHANGE','CHANGE_TASK_DUE'].includes(command.type);
}

export function taskScheduleDocument(state:Pick<State,'current'>,taskId:string):TaskScheduleDocument|undefined {
 const row=state.current?.find(row=>row.kind==='schedule'&&row.entityId===taskId);
 const document=row?.body.document as TaskScheduleDocument|undefined;
 return document?.kind==='task_schedule'?structuredClone(document):undefined;
}

function ensureCurrent(state:State):void {if(!state.current)state.current=materializeCurrent(state).current;}
function newDocument(taskId:string):TaskScheduleDocument{return {kind:'task_schedule',taskId,version:1,firstInProgressDate:'',dueChanges:[],deliveries:[]};}
function editableDocument(state:State,taskId:string):{document:TaskScheduleDocument;existing:boolean}{const current=taskScheduleDocument(state,taskId);return {document:current??newDocument(taskId),existing:!!current};}
function saveDocument(state:State,document:TaskScheduleDocument,existing:boolean):void {ensureCurrent(state);if(existing)document.version++;setCurrent(state,'schedule',document.taskId,{id:document.taskId,document});}
function task(state:State,id:string):Task {const value=state.tasks.find(row=>row.id===id);if(!value)fail('NOT_FOUND','Task not found.',404);return value;}
function revision(value:{version:number},expected:number):void {if(value.version!==expected)fail('CONFLICT','Task or schedule data changed. Reload before saving.',409);}

export function recordFirstInProgress(state:State,taskId:string,now:string):void {
 const current=taskScheduleDocument(state,taskId);if(current?.firstInProgressDate)return;
 const {document,existing}=editableDocument(state,taskId);document.firstInProgressDate=bangkokDate(new Date(now));saveDocument(state,document,existing);
}

export function workStartedEvidence(state:State,taskId:string):{date:string;source:WorkStartedSource}|null {
 const actual=state.fte.actualEntries.filter(row=>row.taskId===taskId).map(row=>row.workDate).sort()[0];
 if(actual)return {date:actual,source:'FTE_ACTUAL'};
 const fallback=taskScheduleDocument(state,taskId)?.firstInProgressDate;
 return fallback?{date:fallback,source:'STATUS_TRANSITION'}:null;
}

export function taskHasStarted(state:State,target:Task):boolean {
 return !!workStartedEvidence(state,target.id)||['IN_PROGRESS','IN_REVIEW','DONE'].includes(target.status);
}

export function latestDeliveryAttempt(state:State,taskId:string):TaskDeliveryAttempt|undefined {
 return taskScheduleDocument(state,taskId)?.deliveries.slice().sort((a,b)=>b.sequence-a.sequence)[0];
}

export function captureTaskDelivery(state:State,target:Task,actorId:string,now:string,closed:boolean):TaskDeliveryAttempt {
 const entries=state.fte.actualEntries.filter(row=>row.taskId===target.id);
 if(!entries.length)fail('ACTUAL_REQUIRED','Record Actual effort before submitting or completing this task.',409);
 const {document,existing}=editableDocument(state,target.id);
 if(document.dueChanges.some(row=>row.status==='REQUESTED'))fail('CONFLICT','Resolve the pending Due change before submitting or completing this task.',409);
 const evidence=workStartedEvidence(state,target.id);if(!evidence)fail('ACTUAL_REQUIRED','Task execution evidence is required before delivery.',409);
 const workFinishedDate=entries.map(row=>row.workDate).sort().at(-1)!;
 const attempt:TaskDeliveryAttempt={id:uid('delivery'),sequence:document.deliveries.length+1,plannedStartDate:target.plannedStartDate??'',dueDate:target.dueDate,workStartedDate:evidence.date,workStartedSource:evidence.source,workFinishedDate,submittedAt:now,submittedBy:actorId,reviewRequired:target.requiresReview,status:closed?'CLOSED':'SUBMITTED',returnedAt:'',closedAt:closed?now:'',closedBy:closed?actorId:''};
 document.deliveries.push(attempt);saveDocument(state,document,existing);return structuredClone(attempt);
}

export function closeTaskDelivery(state:State,taskId:string,actorId:string,now:string):TaskDeliveryAttempt|undefined {
 const current=taskScheduleDocument(state,taskId);if(!current)return undefined;
 const index=current.deliveries.map(row=>row.status).lastIndexOf('SUBMITTED');if(index<0)return undefined;
 const attempt=current.deliveries[index];attempt.status='CLOSED';attempt.closedAt=now;attempt.closedBy=actorId;current.version++;ensureCurrent(state);setCurrent(state,'schedule',taskId,{id:taskId,document:current});return structuredClone(attempt);
}

export function returnTaskDelivery(state:State,taskId:string,now:string):TaskDeliveryAttempt|undefined {
 const current=taskScheduleDocument(state,taskId);if(!current)return undefined;
 const index=current.deliveries.map(row=>row.status).lastIndexOf('SUBMITTED');if(index<0)return undefined;
 const attempt=current.deliveries[index];attempt.status='RETURNED';attempt.returnedAt=now;current.version++;ensureCurrent(state);setCurrent(state,'schedule',taskId,{id:taskId,document:current});return structuredClone(attempt);
}

export function assertActualDateAllowedForTask(state:State,taskId:string,workDate:string):void {
 if(!taskId)return;const target=task(state,taskId),delivery=latestDeliveryAttempt(state,taskId);
 if(delivery&&closedForSchedule(target)&&workDate>delivery.workFinishedDate)fail('REOPEN_REQUIRED','This Actual occurs after the recorded Work Finished date. Return or reopen the Task before recording new execution.',409);
}

export function assertActualDeletePreservesDeliveryEvidence(state:State,taskId:string,deleteId:string):void {
 if(!taskId||!taskScheduleDocument(state,taskId)?.deliveries.length)return;
 if(!state.fte.actualEntries.some(row=>row.taskId===taskId&&row.id!==deleteId))fail('ACTUAL_REQUIRED','A delivered Task must retain Actual execution evidence.',409);
}

function assertDueWorkflowAvailable(state:State,target:Task):void {
 if(!taskHasStarted(state,target))fail('INVALID_STATE','Use the Task editor to change Due before work starts.',409);
 if(['IN_REVIEW','DONE','CANCELLED'].includes(target.status))fail('INVALID_STATE','Due cannot change during review or after closure. Return or reopen the Task first.',409);
}
function assertDueDate(target:Task,toDueDate:string):void {if(target.plannedStartDate&&toDueDate<target.plannedStartDate)fail('VALIDATION','Due cannot be before Planned Start.');if(toDueDate===target.dueDate)fail('VALIDATION','Choose a different Due date.');}

export function applyTaskScheduleCommand(state:State,actor:Member,command:TaskScheduleCommand,now:string,actorScope?:ActorScope):{result:CommandResult;detail:string;changes:Record<string,unknown>} {
 const target=task(state,command.taskId),scope=actorScope??deriveActorScope(state.access,actor),manager=accessEnforced(state)?canManageTask(state,scope,target,'task.manage'):actor.role==='PM';if(!canWriteVisibleTask(state,scope,target))fail('FORBIDDEN','Task is outside your current Team scope.',403);revision(target,command.taskVersion);assertDueWorkflowAvailable(state,target);
 if(command.type==='REQUEST_TASK_DUE_CHANGE'){
  if(!manager&&target.ownerId!==actor.id)fail('FORBIDDEN','Only the Task Owner or task manager can request a Due change.',403);assertDueDate(target,command.toDueDate);
  const {document,existing}=editableDocument(state,target.id);if(document.dueChanges.some(row=>row.status==='REQUESTED'))fail('CONFLICT','A Due change request is already pending.',409);
  const request:DueChangeRequest={id:uid('due'),fromDueDate:target.dueDate,toDueDate:command.toDueDate,reasonCategory:command.reasonCategory,reasonDetail:command.reasonDetail,status:'REQUESTED',requestedBy:actor.id,requestedAt:now,decidedBy:'',decidedAt:'',decisionNote:'',version:1};document.dueChanges.push(request);saveDocument(state,document,existing);
  return {result:{id:target.id,version:target.version},detail:'ส่งคำขอเปลี่ยนกำหนดส่งงาน',changes:{dueChange:request}};
 }
 if(command.type==='DECIDE_TASK_DUE_CHANGE'){
  if(!manager)fail('FORBIDDEN','Only a task manager can decide a Due change.',403);
  const {document,existing}=editableDocument(state,target.id);if(!existing)fail('NOT_FOUND','Due change request not found.',404);const request=document.dueChanges.find(row=>row.id===command.requestId);if(!request)fail('NOT_FOUND','Due change request not found.',404);revision(request,command.requestVersion);if(request.status!=='REQUESTED')fail('INVALID_STATE','Due change request is no longer pending.',409);if(target.dueDate!==request.fromDueDate)fail('CONFLICT','Task Due changed after this request. Reload before deciding.',409);
  request.status=command.approved?'APPROVED':'REJECTED';request.decidedBy=actor.id;request.decidedAt=now;request.decisionNote=command.decisionNote;request.version++;
  const before=target.dueDate;if(command.approved){if(target.plannedStartDate&&request.toDueDate<target.plannedStartDate)fail('VALIDATION','Due cannot be before Planned Start.');target.dueDate=request.toDueDate;target.version++;target.updatedAt=now;}
  saveDocument(state,document,existing);return {result:{id:target.id,version:target.version},detail:command.approved?'อนุมัติคำขอเปลี่ยนกำหนดส่งงาน':'ปฏิเสธคำขอเปลี่ยนกำหนดส่งงาน',changes:{dueChange:request,dueDate:{before,after:target.dueDate}}};
 }
 if(!manager)fail('FORBIDDEN','Only a task manager can apply a direct Due change.',403);assertDueDate(target,command.toDueDate);
 const {document,existing}=editableDocument(state,target.id);if(document.dueChanges.some(row=>row.status==='REQUESTED'))fail('CONFLICT','Resolve the pending Due change request before applying a direct Due change.',409);
 const before=target.dueDate,request:DueChangeRequest={id:uid('due'),fromDueDate:before,toDueDate:command.toDueDate,reasonCategory:command.reasonCategory,reasonDetail:command.reasonDetail,status:'APPROVED',requestedBy:actor.id,requestedAt:now,decidedBy:actor.id,decidedAt:now,decisionNote:command.reasonDetail,version:1};document.dueChanges.push(request);target.dueDate=command.toDueDate;target.version++;target.updatedAt=now;saveDocument(state,document,existing);
 return {result:{id:target.id,version:target.version},detail:'เปลี่ยนกำหนดส่งงาน',changes:{dueChange:request,dueDate:{before,after:target.dueDate}}};
}

export function taskScheduleView(state:State,taskId:string):TaskScheduleView {
 const target=task(state,taskId),document=taskScheduleDocument(state,taskId),evidence=workStartedEvidence(state,taskId),calendar=getCalendar(state);
 const raw=document?.deliveries.slice().sort((a,b)=>b.sequence-a.sequence)[0]??null;
 const deliveryVariance=raw?.dueDate?workingDayDelta(raw.dueDate,raw.workFinishedDate,calendar):null;
 const latestDelivery=raw?{...raw,deliveryVarianceWorkingDays:deliveryVariance,onTime:deliveryVariance===null?null:deliveryVariance<=0,approvalLeadWorkingDays:raw.reviewRequired&&raw.closedAt?workingDayDelta(bangkokDate(new Date(raw.submittedAt)),bangkokDate(new Date(raw.closedAt)),calendar):null}:null;
 const finalClosedAt=document?.deliveries.filter(row=>row.status==='CLOSED'&&row.closedAt).sort((a,b)=>b.sequence-a.sequence)[0]?.closedAt??'';
 const pendingDueChange=document?.dueChanges.find(row=>row.status==='REQUESTED')??null;
 return {taskId,plannedStartDate:target.plannedStartDate??'',dueDate:target.dueDate,workStartedDate:evidence?.date??'',workStartedSource:evidence?.source??'',startVarianceWorkingDays:target.plannedStartDate&&evidence?workingDayDelta(target.plannedStartDate,evidence.date,calendar):null,latestDelivery,dueChanges:structuredClone(document?.dueChanges??[]),pendingDueChange:pendingDueChange?structuredClone(pendingDueChange):null,finalClosedAt};
}

export function taskScheduleViews(state:State):Record<string,TaskScheduleView>{return Object.fromEntries(state.tasks.map(row=>[row.id,taskScheduleView(state,row.id)]));}

export function validateTaskScheduleDocuments(state:State):void {
 const tasks=new Set(state.tasks.map(row=>row.id)),members=new Set(state.members.map(row=>row.id));
 const bad=(field:string):never=>fail('STATE_DATA',`Invalid persisted task schedule: ${field}`,503);
 const text=(value:unknown,max=4000,empty=false)=>{if(typeof value!=='string'||value.length>max||(!empty&&!value.trim()))bad('text');return value as string;};
 const timestamp=(value:unknown,optional=false)=>{const raw=typeof value==='string'?value:'';if(!validTimestamp(raw,optional))bad('timestamp');return raw;};
 const date=(value:unknown,optional=false)=>{const raw=typeof value==='string'?value:'';if(!validDate(raw,optional))bad('date');return raw;};
 const integer=(value:unknown)=>{if(!Number.isSafeInteger(value)||Number(value)<1)bad('version');return Number(value);};
 const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
 for(const row of state.current??[]){if(row.kind!=='schedule')continue;if(!tasks.has(row.entityId)||row.id!=='schedule:'+row.entityId||!object(row.body)||row.body.id!==row.entityId||!object(row.body.document))bad('identity');const doc=row.body.document as Record<string,unknown>;if(doc.kind!=='task_schedule'||doc.taskId!==row.entityId)bad('document identity');integer(doc.version);date(doc.firstInProgressDate,true);const dueChanges=doc.dueChanges,deliveries=doc.deliveries;if(!Array.isArray(dueChanges)||dueChanges.length>500||!Array.isArray(deliveries)||deliveries.length>500)bad('arrays');const dueIds=new Set<string>();for(const raw of dueChanges as unknown[]){if(!object(raw))bad('due change');const request=raw as Record<string,unknown>,id=text(request.id,250);if(dueIds.has(id))bad('duplicate due');dueIds.add(id);date(request.fromDueDate,true);date(request.toDueDate);if(!DUE_CHANGE_REASONS.includes(request.reasonCategory as never)||!['REQUESTED','APPROVED','REJECTED'].includes(String(request.status)))bad('due choice');text(request.reasonDetail);if(!members.has(text(request.requestedBy,250)))bad('due requester');timestamp(request.requestedAt);const decidedBy=text(request.decidedBy,250,true);if(decidedBy&&!members.has(decidedBy))bad('due decider');timestamp(request.decidedAt,true);text(request.decisionNote,4000,true);integer(request.version);if(request.status==='REQUESTED'&&(decidedBy||request.decidedAt))bad('pending due decision');if(request.status!=='REQUESTED'&&(!decidedBy||!request.decidedAt))bad('decided due decision');}
  const deliveryIds=new Set<string>();let sequence=0;for(const raw of deliveries as unknown[]){if(!object(raw))bad('delivery');const delivery=raw as Record<string,unknown>,id=text(delivery.id,250);if(deliveryIds.has(id))bad('duplicate delivery');deliveryIds.add(id);const next=integer(delivery.sequence);if(next!==++sequence)bad('delivery sequence');date(delivery.plannedStartDate,true);date(delivery.dueDate,true);const started=date(delivery.workStartedDate),finished=date(delivery.workFinishedDate);if(started>finished)bad('delivery range');if(!['FTE_ACTUAL','STATUS_TRANSITION'].includes(String(delivery.workStartedSource)))bad('delivery source');timestamp(delivery.submittedAt);if(!members.has(text(delivery.submittedBy,250)))bad('delivery submitter');if(typeof delivery.reviewRequired!=='boolean')bad('delivery review flag');if(!['SUBMITTED','RETURNED','CLOSED'].includes(String(delivery.status)))bad('delivery status');timestamp(delivery.returnedAt,true);timestamp(delivery.closedAt,true);const closedBy=text(delivery.closedBy,250,true);if(closedBy&&!members.has(closedBy))bad('delivery closer');if(delivery.status==='SUBMITTED'&&(delivery.returnedAt||delivery.closedAt||closedBy))bad('submitted delivery');if(delivery.status==='RETURNED'&&!delivery.returnedAt)bad('returned delivery');if(delivery.status==='CLOSED'&&(!delivery.closedAt||!closedBy))bad('closed delivery');}
 }
}
