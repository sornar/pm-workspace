import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {actorScope,canReadMember,canReadTask} from '../src/domain/access.ts';
import {activeActor,applyCommand} from '../src/domain/engine.ts';
import {getCalendar,shiftCalendarDate} from '../src/domain/work-calendar.ts';
import {bauDueDate} from '../src/domain/bau-recurrence.ts';
import {validateBauSchedule as validateSchedule,bauReferencesVisible} from './bau-validation.ts';
import {normalizeBauListQuery,type BauScheduleList,type BauScheduleDetail,type BauEditorContext,type BauPreview,type BauDefinitionPreview,type BauFuturePreview} from '../src/domain/bau-view.ts';
import {bauCard,bauDetail,bauEditorContext,bauRows,bauDefinition} from './bau-read-view.ts';
import {previewBauSchedule,requiredBauDate,type BauOccurrencePageOptions} from './bau-schedule-preview.ts';
import {DomainError,dateOnly,fail,identifier,record,text} from '../src/domain/validation.ts';
import {parseBauEnvelope,verifyBauWriteResult,bauEnvelopeScheduleId,type BauEnvelope} from '../src/domain/bau-envelope.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';
import {validateBauReceipt,eligibleBauRejection,type BauReceipt,type BauRejection,type BauAction} from './bau-receipt-validator.ts';
import type {State} from '../src/domain/model.ts';

import type {BauStatus,BauTaskTemplate,BauSchedule,BauGeneratedOccurrence,BauOverride} from '../src/domain/bau-model.ts';
export type {BauStatus,BauTaskTemplate,BauScheduleDefinition,BauScheduleSegment,BauSchedule,BauGeneratedOccurrence,BauOverride} from '../src/domain/bau-model.ts';
export type {BauReceipt} from './bau-receipt-validator.ts';
export interface BauLedger {schedules:Record<string,BauSchedule>;occurrences:Record<string,BauGeneratedOccurrence>;receipts:Record<string,BauReceipt>;overrides:Record<string,BauOverride>}
export interface BauSnapshot {state:State;ledger:BauLedger}
export interface BauHistoryEntry {schedule:BauSchedule;overrides:Record<string,BauOverride>;}
export interface BauHistoryData {items:BauHistoryEntry[];total:number;}
export interface BauHistoryPage {limit:number;offset:number;}
export interface BauStore {
 readonly scope:string;
 read<T>(work:(draft:BauSnapshot)=>T|Promise<T>):Promise<T>;
 readHistory?<T>(scheduleId:string,page:BauHistoryPage,work:(draft:BauSnapshot,history:BauHistoryData)=>T|Promise<T>):Promise<T>;
 transact<T>(work:(draft:BauSnapshot)=>Promise<T>):Promise<T>;
}
const clone=<T>(value:T):T=>structuredClone(value);
const key=(a:string,b:string)=>JSON.stringify([a,b]);
const checksum=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function requireBauReceipt(value:unknown):BauReceipt {
 try{return validateBauReceipt(value);}catch{return fail('RECEIPT_CORRUPT','BAU receipt cannot be verified.',503);}
}
function legacyReceipt(value:unknown):BauReceipt {
 const receipt=requireBauReceipt(value);
 if(receipt.binding)fail('BOUND_RECEIPT_REQUIRED','Use the original bound BAU command to recover this result.',503);
 return receipt;
}
function bauTerminalError(rejection:BauRejection,message?:string):DomainError {
 return Object.assign(new DomainError(rejection.code,message??'The original BAU request was rejected. Refresh authorized data before another request.',rejection.status),{outcome:'rejected'});
}
function boundAction(envelope:BauEnvelope):BauAction {
 switch(envelope.command.type){
  case 'SAVE_BAU_SCHEDULE':return 'SAVE';
  case 'SET_BAU_SCHEDULE_STATE':return 'STATE';
  case 'OVERRIDE_BAU_OCCURRENCE':return 'THIS';
  case 'SKIP_BAU_OCCURRENCE':return 'SKIP';
  case 'CHANGE_BAU_FUTURE':return 'FUTURE';
  case 'CONFIRM_BAU_OCCURRENCES':return 'CONFIRM';
 }
}
function rid(value:unknown){const v=identifier(value);if(v.length<8||v.length>120)fail('VALIDATION','Stable BAU request ID required.');return v;}
function bangkokDay(instant:string):string {
 const d=new Date(instant);if(!Number.isFinite(d.getTime()))fail('VALIDATION','Invalid server timestamp.');
 const pieces=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d);
 const p=(name:string)=>pieces.find(item=>item.type===name)?.value??'';
 return p('year')+'-'+p('month')+'-'+p('day');
}
function visible(state:State,actorId:string,teamId:string):boolean {
 const actor=activeActor(state,actorId),scope=actorScope(state.access,actor);
 return scope.workspaceRole==='WORKSPACE_ADMIN'||(state.access?.cutover?.mode!=='ENFORCED')||scope.visibleTeamIds.has(teamId);
}
function manager(state:State,actorId:string,teamId:string):boolean {
 const actor=activeActor(state,actorId),scope=actorScope(state.access,actor);
 return scope.workspaceRole==='WORKSPACE_ADMIN'||scope.teamRoles.get(teamId)==='TEAM_PM';
}
function confirmAllowed(state:State,actorId:string,definition:BauSchedule,task?:Pick<BauTaskTemplate,'ownerId'|'requiresReview'>):void {
 if(!visible(state,actorId,definition.teamId))fail('FORBIDDEN','Recurring work is outside your Team.',403);
 if(manager(state,actorId,definition.teamId))return;
 if(definition.ownerId!==actorId||(task&&(task.ownerId!==actorId||task.requiresReview))) {
  fail('FORBIDDEN','Member may only confirm assigned self-owned no-review work.',403);
 }
}
function requireGeneratedTaskRead(state:State,actorId:string,occurrence:BauGeneratedOccurrence):void {
 const task=state.tasks.find(row=>row.id===occurrence.taskId);
 if(!task)fail('STATE_DATA','Generated Task mapping missing.',503);
 const scope=actorScope(state.access,activeActor(state,actorId));
 if(!canReadTask(state,scope,task))fail('FORBIDDEN','Generated Task is outside your current Team scope.',403);
}

/** Memory pilot: native PM State and BAU ledger commit atomically under one serialized lock. */
export class MemoryBauStore {
 readonly scope:string;
 private value:BauSnapshot;
 private pending:Promise<unknown>=Promise.resolve();
 private versions=new Map<string,BauHistoryEntry[]>();
 private contextVersion=0;
 constructor(state:State,scope:string) {this.scope=scope;this.value={state:clone(state),ledger:{schedules:{},occurrences:{},receipts:{},overrides:{}}};}
 snapshot():State{return clone(this.value.state);}
 occurrences():BauGeneratedOccurrence[]{return clone(Object.values(this.value.ledger.occurrences));}
 mutateState(change:(state:State)=>void):void {this.contextVersion++;change(this.value.state);}
 async read<T>(work:(draft:BauSnapshot)=>T|Promise<T>):Promise<T> {
  await this.pending;
  return clone(await work(clone(this.value)));
 }
 async readHistory<T>(scheduleId:string,page:BauHistoryPage,work:(draft:BauSnapshot,history:BauHistoryData)=>T|Promise<T>):Promise<T> {
  await this.pending;
  const versions=this.versions.get(scheduleId)??[];
  return clone(await work(clone(this.value),{total:versions.length,items:clone([...versions].reverse().slice(page.offset,page.offset+page.limit))}));
 }
 async transact<T>(work:(draft:BauSnapshot)=>Promise<T>):Promise<T> {
  const op=this.pending.then(async()=>{
   const version=this.contextVersion,next=clone(this.value),result=await work(next),changes:Array<[string,BauHistoryEntry]>=[];
   if(this.contextVersion!==version)fail('AUTHORITY_CHANGED','BAU context changed during the transaction.',503);
   for(const [id,schedule] of Object.entries(next.ledger.schedules)){
    const previous=this.value.ledger.schedules[id];
    const overrides=Object.fromEntries(Object.entries(next.ledger.overrides).filter(([identity])=>JSON.parse(identity)[0]===id));
    const beforeOverrides=Object.fromEntries(Object.entries(this.value.ledger.overrides).filter(([identity])=>JSON.parse(identity)[0]===id));
    if(JSON.stringify({schedule,overrides})===JSON.stringify({schedule:previous,overrides:beforeOverrides}))continue;
    if(previous&&schedule.version!==previous.version+1)fail('CONFLICT','Schedule version must advance by one.',409);
    changes.push([id,clone({schedule,overrides})]);
   }
   for(const [id,entry] of changes)this.versions.set(id,[...(this.versions.get(id)??[]),entry]);
   this.value=next;return clone(result);
  });
  this.pending=op.catch(()=>{});
  return op;
 }
}
interface PreviewToken {
 actorId:string;scope:string;scheduleId:string;version:number;calendarVersion:number;
 window:{start:string;endExclusive:string};keys:string[];exp:number;page?:BauOccurrencePageOptions;
}
export class BauService {
 private store:BauStore;
 private secret:string;
 constructor(store:BauStore,secret:string) {
  if(secret.length<32)fail('VALIDATION','BAU preview signing key too short.');
  this.store=store;this.secret=secret;
 }
 /** Request-local binding: recheck the verified subject inside every read/write snapshot. */
 forSession(actorId:string,subject:string):BauService {
  const verify=(draft:BauSnapshot)=>{
   const actor=activeActor(draft.state,actorId);
   if(!subject||actor.googleSub!==subject)fail('FORBIDDEN','Session identity has changed. Sign in again.',403);
  };
  const store=this.store;
  return new BauService({scope:store.scope,
   read:work=>store.read(draft=>{verify(draft);return work(draft);}),
   ...(store.readHistory?{readHistory:<T>(id:string,page:BauHistoryPage,work:(draft:BauSnapshot,history:BauHistoryData)=>T|Promise<T>)=>
    store.readHistory!(id,page,(draft,history)=>{verify(draft);return work(draft,history);})}:{}),
   transact:work=>store.transact(draft=>{verify(draft);return work(draft);}),
  },this.secret);
 }
 private sign(body:string){return createHmac('sha256',this.secret).update(body).digest('base64url');}
 private parseToken(token:string):PreviewToken {
  if(typeof token!=='string'||token.length>12000)fail('TOKEN_INVALID','Invalid BAU preview token.',400);
  const parts=token.split('.');
  if(parts.length!==2)fail('TOKEN_INVALID','Invalid BAU preview token.',400);
  const wanted=this.sign(parts[0]),a=Buffer.from(wanted),b=Buffer.from(parts[1]);
  if(a.length!==b.length||!timingSafeEqual(a,b))fail('TOKEN_INVALID','BAU preview token was changed.',400);
  try{return JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8')) as PreviewToken;}
  catch{return fail('TOKEN_INVALID','Invalid BAU preview payload.',400);}
 }
 /** Conservative current authorization; inability to prove a target is not terminal. */
 private authorizeBound(draft:BauSnapshot,actorId:string,envelope:BauEnvelope,now:string):void {
  activeActor(draft.state,actorId);
  const command=envelope.command,scheduleId=bauEnvelopeScheduleId(envelope);
  const source=draft.ledger.schedules[scheduleId];
  if(command.type==='SAVE_BAU_SCHEDULE'){
   const definition=command.definition;
   if((source&&(source.teamId!==definition.teamId||!bauReferencesVisible(draft.state,actorId,source)||
       source.segments.some(segment=>!bauReferencesVisible(draft.state,actorId,source,segment.task))))||
     !visible(draft.state,actorId,definition.teamId)||!manager(draft.state,actorId,definition.teamId)||
     !bauReferencesVisible(draft.state,actorId,definition))
    fail('FORBIDDEN','Current BAU authority cannot be verified.',403);
   return;
  }
  if(!source||!visible(draft.state,actorId,source.teamId))fail('FORBIDDEN','Current BAU authority cannot be verified.',403);
  if(command.type!=='CONFIRM_BAU_OCCURRENCES'){
   if(!manager(draft.state,actorId,source.teamId)||!bauReferencesVisible(draft.state,actorId,source)||
     source.segments.some(segment=>!bauReferencesVisible(draft.state,actorId,source,segment.task)))
    fail('FORBIDDEN','Current BAU authority cannot be verified.',403);
   if(command.type==='CHANGE_BAU_FUTURE'&&command.changes.task&&
     !bauReferencesVisible(draft.state,actorId,source,command.changes.task))fail('FORBIDDEN','Current BAU authority cannot be verified.',403);
   if(command.type==='CHANGE_BAU_FUTURE')for(const [identity,override] of Object.entries(draft.ledger.overrides)){
    let target:unknown;
    try{target=JSON.parse(identity);}catch{return fail('STATE_DATA','BAU override identity cannot be verified.',503);}
    if(!Array.isArray(target)||target.length!==2||typeof target[0]!=='string'||typeof target[1]!=='string')
     fail('STATE_DATA','BAU override identity cannot be verified.',503);
    if(target[0]!==source.id||target[1]<command.effectiveFrom||!override.ownerId)continue;
    const segment=source.segments.filter(row=>row.effectiveFrom<=target[1]).at(-1);
    if(!segment||!bauReferencesVisible(draft.state,actorId,source,{...segment.task,ownerId:override.ownerId}))
     fail('FORBIDDEN','Current BAU authority cannot be verified.',403);
   }
   if(command.type==='OVERRIDE_BAU_OCCURRENCE'||command.type==='SKIP_BAU_OCCURRENCE'){
    const nominal=command.originalRecurrenceId;
    const row=previewBauSchedule(draft,source,{start:nominal,endExclusive:shiftCalendarDate(nominal,1)},bangkokDay(now)).items[0];
    if(!row||!bauReferencesVisible(draft.state,actorId,source,row.task))fail('FORBIDDEN','Current BAU authority cannot be verified.',403);
    if(command.type==='OVERRIDE_BAU_OCCURRENCE'&&command.changes.ownerId&&
      !bauReferencesVisible(draft.state,actorId,source,{...row.task,ownerId:command.changes.ownerId}))
     fail('FORBIDDEN','Current BAU authority cannot be verified.',403);
   }
   return;
  }
  confirmAllowed(draft.state,actorId,source);
  const token=this.parseToken(command.previewToken),today=bangkokDay(now);
  if(token.actorId!==actorId||token.scope!==this.store.scope||token.scheduleId!==scheduleId||
    !Array.isArray(token.keys)||command.selected.some(id=>!token.keys.includes(id)))
   fail('FORBIDDEN','Current BAU confirmation authority cannot be verified.',403);
  let rows:ReturnType<typeof previewBauSchedule>['items'];
  try{rows=previewBauSchedule(draft,source,token.window,today,token.page).items;}
  catch{return fail('FORBIDDEN','Current BAU confirmation authority cannot be verified.',403);}
  for(const nominal of command.selected){
   const row=rows.find(item=>item.originalRecurrenceId===nominal);
   if(!row||!bauReferencesVisible(draft.state,actorId,source,row.task))fail('FORBIDDEN','Current BAU confirmation authority cannot be verified.',403);
   confirmAllowed(draft.state,actorId,source,row.task);
   if(row.dueDate<today&&!manager(draft.state,actorId,source.teamId))fail('FORBIDDEN','Current BAU catch-up authority cannot be verified.',403);
   const occurrence=draft.ledger.occurrences[key(scheduleId,nominal)];
   if(occurrence)requireGeneratedTaskRead(draft.state,actorId,occurrence);
  }
 }
 /** One outer writer transaction owns PM Task effects, BAU ledger and the new binding. */
 async executeBound(actorId:string,input:unknown,now=new Date().toISOString()):Promise<unknown> {
  const settled=await this.store.transact(async draft=>{
   activeActor(draft.state,actorId);
   const envelope=parseBauEnvelope(input),request=envelope.requestId,scheduleId=bauEnvelopeScheduleId(envelope);
   const action=boundAction(envelope),commandHash=await envelopeDigest('bau',envelope),identity=key(actorId,request);
   this.authorizeBound(draft,actorId,envelope,now);
   const stored=Object.hasOwn(draft.ledger.receipts,identity)?requireBauReceipt(draft.ledger.receipts[identity]):null;
   if(stored){
    if(!stored.binding)fail('LEGACY_RECEIPT_UNBOUND','The original BAU receipt lacks a complete command binding.',503);
    if(stored.binding.commandHash!==commandHash||stored.action!==action||stored.scheduleId!==scheduleId)
     fail('IDEMPOTENCY_CONFLICT','BAU request ID reused for different data.',409);
    if(stored.rejection)return {kind:'rejected' as const,rejection:stored.rejection};
    return {kind:'completed' as const,result:verifyBauWriteResult(stored.result,envelope)};
   }
   const before=clone(draft);
   const localStore:BauStore={scope:this.store.scope,read:async work=>work(draft),transact:async work=>work(draft)};
   const local=new BauService(localStore,this.secret),command=envelope.command;
   try{
    let result:unknown;
    switch(command.type){
     case 'SAVE_BAU_SCHEDULE':result=await local.saveSchedule(actorId,request,command.definition,now);break;
     case 'SET_BAU_SCHEDULE_STATE':result=await local.setStatus(actorId,request,command.scheduleId,command.version,command.status,now);break;
     case 'OVERRIDE_BAU_OCCURRENCE':result=await local.overrideThis(actorId,request,command.scheduleId,command.version,command.originalRecurrenceId,command.changes,command.reason,now);break;
     case 'SKIP_BAU_OCCURRENCE':result=await local.skipOccurrence(actorId,request,command.scheduleId,command.version,command.originalRecurrenceId,command.reason,now);break;
     case 'CHANGE_BAU_FUTURE':result=await local.changeFuture(actorId,request,command.scheduleId,command.version,command.effectiveFrom,command.changes,command.reason,now);break;
     case 'CONFIRM_BAU_OCCURRENCES':{
      const {type,...confirmation}=command;void type;
      result=await local.confirm(actorId,{...confirmation,requestId:request},now);break;
     }
    }
    const verified=verifyBauWriteResult(result,envelope),created=requireBauReceipt(draft.ledger.receipts[identity]);
    if(created.binding||created.rejection||created.action!==action||created.scheduleId!==scheduleId||JSON.stringify(created.result)!==JSON.stringify(verified))
     fail('RECEIPT_CORRUPT','The new BAU receipt cannot be verified.',503);
    draft.ledger.receipts[identity]={...created,binding:{version:1,commandHash}};
    return {kind:'completed' as const,result:verified};
   }catch(error){
    draft.state=before.state;draft.ledger=before.ledger;
    const rejection=error instanceof DomainError?eligibleBauRejection(error.code,error.status):null;
    if(!rejection)throw error;
    this.authorizeBound(draft,actorId,envelope,now);
    if(Object.hasOwn(draft.ledger.receipts,identity))fail('RECEIPT_CORRUPT','BAU receipt changed during rollback.',503);
    draft.ledger.receipts[identity]={hash:checksum({terminal:1,commandHash}),action,scheduleId,binding:{version:1,commandHash},rejection};
    return {kind:'rejected' as const,rejection,message:(error as DomainError).message.replace(`${(error as DomainError).code}: `,'')};
   }
  });
  if(settled.kind==='rejected')throw bauTerminalError(settled.rejection,'message' in settled?settled.message:undefined);
  return settled.result;
 }
 /** The original envelope supplies target references; no snapshot is stored in rejection receipts. */
 async boundOutcome(actorId:string,input:unknown,now=new Date().toISOString()) {
  return this.store.transact(async draft=>{
   activeActor(draft.state,actorId);
   const envelope=parseBauEnvelope(input),request=envelope.requestId,scheduleId=bauEnvelopeScheduleId(envelope);
   const action=boundAction(envelope),commandHash=await envelopeDigest('bau',envelope),identity=key(actorId,request);
   this.authorizeBound(draft,actorId,envelope,now);
   if(!Object.hasOwn(draft.ledger.receipts,identity))return {status:'unfinished' as const,requestId:request};
   const receipt=requireBauReceipt(draft.ledger.receipts[identity]);
   if(!receipt.binding)return {status:'legacy_unbound' as const,requestId:request};
   if(receipt.binding.commandHash!==commandHash||receipt.action!==action||receipt.scheduleId!==scheduleId)
    fail('IDEMPOTENCY_CONFLICT','BAU request ID reused for different data.',409);
   if(receipt.rejection)return {status:'rejected' as const,requestId:request,bindingVersion:1 as const,commandHash,error:receipt.rejection};
   return {status:'completed' as const,requestId:request,bindingVersion:1 as const,commandHash,result:verifyBauWriteResult(receipt.result,envelope)};
  });
 }
 async saveSchedule(actorId:string,requestId:string,definition:unknown,now=new Date().toISOString()):Promise<{id:string;version:number}> {
  const id=rid(requestId),hash=checksum(definition);
  return this.store.transact(async draft=>{
   const parsed=validateSchedule(draft.state,definition,actorId),actor=activeActor(draft.state,actorId);
   if(!manager(draft.state,actorId,parsed.teamId))fail('FORBIDDEN','Only Team PM or Workspace Admin can manage BAU schedules.',403);
   const identity=key(actorId,id),previous=draft.ledger.receipts[identity];
   if(Object.hasOwn(draft.ledger.receipts,identity)){const receipt=legacyReceipt(previous);if(receipt.hash!==hash)fail('IDEMPOTENCY_CONFLICT','BAU request ID payload differs.',409);return clone(receipt.result as {id:string;version:number});}
   if(draft.ledger.schedules[parsed.id])fail('CONFLICT','BAU schedule ID exists.',409);
   const result={id:parsed.id,version:1};
   draft.ledger.schedules[parsed.id]={...parsed,status:'DRAFT',version:1,calendarVersion:getCalendar(draft.state).version,
     segments:[{effectiveFrom:parsed.rule.anchor,rule:clone(parsed.rule),dueRule:clone(parsed.dueRule),task:clone(parsed.task),version:1}],
     createdBy:actor.id,createdAt:now,updatedAt:now};
   draft.ledger.receipts[identity]={hash,action:'SAVE',scheduleId:parsed.id,result};
   return result;
  });
 }
 async setStatus(actorId:string,requestId:string,scheduleId:string,version:number,status:BauStatus,now=new Date().toISOString()):Promise<{id:string;version:number}> {
  const id=rid(requestId),sched=identifier(scheduleId);
  if(!['ACTIVE','PAUSED','ARCHIVED'].includes(status)||!Number.isSafeInteger(version)||version<1)fail('VALIDATION','Invalid BAU state transition.');
  const hash=checksum({sched,version,status});
  return this.store.transact(async draft=>{
   const source=draft.ledger.schedules[sched];
   if(!source)fail('NOT_FOUND','Recurring schedule not found.',404);
   if(!manager(draft.state,actorId,source.teamId))fail('FORBIDDEN','BAU management forbidden.',403);
   const identity=key(actorId,id),previous=draft.ledger.receipts[identity];
   if(Object.hasOwn(draft.ledger.receipts,identity)){const receipt=legacyReceipt(previous);if(receipt.hash!==hash)fail('IDEMPOTENCY_CONFLICT','BAU request ID payload differs.',409);return clone(receipt.result as {id:string;version:number});}
   if(source.version!==version||source.status==='ARCHIVED')fail('CONFLICT','Recurring schedule was changed.',409);
   const result={id:sched,version:version+1};
   draft.ledger.schedules[sched]={...source,status,version:result.version,updatedAt:now};
   draft.ledger.receipts[identity]={hash,action:'STATE',scheduleId:sched,result};
   return result;
  });
 }
 private async editSchedule(
  actorId:string,requestId:string,scheduleId:string,version:number,action:'THIS'|'SKIP'|'FUTURE',payload:unknown,now:string,
  edit:(draft:BauSnapshot,source:BauSchedule)=>void,
 ):Promise<{id:string;version:number}> {
  const request=rid(requestId),sched=identifier(scheduleId);
  if(!Number.isSafeInteger(version)||version<1)fail('VALIDATION','Invalid schedule version.');
  const hash=checksum({action,sched,version,payload});
  return this.store.transact(async draft=>{
   const source=draft.ledger.schedules[sched];
   if(!source)fail('NOT_FOUND','Recurring schedule not found.',404);
   if(!manager(draft.state,actorId,source.teamId))fail('FORBIDDEN','Only Team PM or Workspace Admin may change recurring work.',403);
   const identity=key(actorId,request),previous=draft.ledger.receipts[identity];
   if(Object.hasOwn(draft.ledger.receipts,identity)){
    const receipt=legacyReceipt(previous);
    if(receipt.hash!==hash||receipt.action!==action)fail('IDEMPOTENCY_CONFLICT','BAU request ID payload differs.',409);
    return clone(receipt.result as {id:string;version:number});
   }
   if(source.version!==version||source.status==='ARCHIVED')fail('CONFLICT','Recurring schedule was changed or archived.',409);
   edit(draft,source);
   source.version=version+1;source.updatedAt=now;
   source.calendarVersion=getCalendar(draft.state).version;
   const result={id:sched,version:source.version};
   draft.ledger.receipts[identity]={hash,action,scheduleId:sched,result};
   return result;
  });
 }
 async overrideThis(
  actorId:string,requestId:string,scheduleId:string,version:number,originalRecurrenceId:string,
  changes:unknown,reason:string,now=new Date().toISOString(),
 ):Promise<{id:string;version:number}> {
  const nominal=requiredBauDate(originalRecurrenceId),input=record(changes);
  const allowed=['startDate','dueDate','title','ownerId'];
  if(!Object.keys(input).length||Object.keys(input).some(x=>!allowed.includes(x)))fail('VALIDATION','Choose valid This override fields.');
  const patch:Partial<BauOverride>={};
  if(input.startDate!==undefined)patch.startDate=requiredBauDate(input.startDate);
  if(input.dueDate!==undefined)patch.dueDate=requiredBauDate(input.dueDate);
  if(input.title!==undefined)patch.title=text(input.title,'Task title',180);
  if(input.ownerId!==undefined)patch.ownerId=identifier(input.ownerId);
  const explanation=text(reason,'Override reason',2000);
  return this.editSchedule(actorId,requestId,scheduleId,version,'THIS',{nominal,patch,reason:explanation},now,(draft,source)=>{
   const row=previewBauSchedule(draft,source,{start:nominal,endExclusive:shiftCalendarDate(nominal,1)},bangkokDay(now)).items[0];
   if(!row)fail('NOT_FOUND','Original recurrence slot does not exist.',404);
   if(row.status==='GENERATED'||row.status==='SKIPPED')fail('CONFLICT','Generated or skipped occurrence cannot be overridden; use the existing Task workflow.',409);
   const identity=key(source.id,nominal),previous=draft.ledger.overrides[identity];
   const override:BauOverride={...previous,...patch,reason:explanation};
   const segment=source.segments.filter(x=>x.effectiveFrom<=nominal).at(-1)!;
   const start=override.startDate??nominal;
   const due=override.dueDate??bauDueDate(start,segment.dueRule,getCalendar(draft.state));
   if(due<start)fail('VALIDATION','Override due date cannot precede its start date.');
   validateSchedule(draft.state,{id:source.id,teamId:source.teamId,ownerId:source.ownerId,
    rule:segment.rule,dueRule:segment.dueRule,
    task:{...segment.task,...(override.title!==undefined?{title:override.title}:{}),
     ...(override.ownerId!==undefined?{ownerId:override.ownerId}:{})}},actorId);
   draft.ledger.overrides[identity]=override;
  });
 }
 async skipOccurrence(
  actorId:string,requestId:string,scheduleId:string,version:number,originalRecurrenceId:string,
  reason:string,now=new Date().toISOString(),
 ):Promise<{id:string;version:number}> {
  const nominal=requiredBauDate(originalRecurrenceId),explanation=text(reason,'Skip reason',2000);
  return this.editSchedule(actorId,requestId,scheduleId,version,'SKIP',{nominal,reason:explanation},now,(draft,source)=>{
   const row=previewBauSchedule(draft,source,{start:nominal,endExclusive:shiftCalendarDate(nominal,1)},bangkokDay(now)).items[0];
   if(!row)fail('NOT_FOUND','Original recurrence slot does not exist.',404);
   if(row.status==='GENERATED'||row.status==='SKIPPED')fail('CONFLICT','Occurrence is already generated or skipped.',409);
   const identity=key(source.id,nominal);
   draft.ledger.overrides[identity]={...draft.ledger.overrides[identity],reason:explanation,skipped:true};
  });
 }
 private futureCandidate(draft:BauSnapshot,source:BauSchedule,version:number,cutoff:string,input:Record<string,unknown>,actorId:string,now:string) {
  if(!Object.keys(input).some(x=>['rule','dueRule','task'].includes(x))||Object.keys(input).some(x=>!['rule','dueRule','task','overrideDecisions'].includes(x)))fail('VALIDATION','Invalid Future change fields.');
  if(input.overrideDecisions!==undefined)for(const [date,decision] of Object.entries(record(input.overrideDecisions))){
   requiredBauDate(date);if(decision!=='RETAIN'&&decision!=='CANCEL')fail('VALIDATION','Invalid Future override decision.');
  }
  const prior=source.segments.filter(x=>x.effectiveFrom<=cutoff).at(-1);
  if(!prior)fail('VALIDATION','Future cutoff precedes this schedule.');
  const generated=Object.values(draft.ledger.occurrences).filter(x=>x.scheduleId===source.id&&x.originalRecurrenceId>=cutoff);
  if(generated.length)fail('CONFLICT','Generated Tasks exist at or after the cutoff: '+generated.map(x=>x.originalRecurrenceId).join(', '),409);
  const parsed=validateSchedule(draft.state,{id:source.id,teamId:source.teamId,ownerId:source.ownerId,
   task:input.task??prior.task,rule:input.rule??prior.rule,dueRule:input.dueRule??prior.dueRule},actorId);
  const candidate:BauSchedule={...source,...parsed,segments:[...source.segments.filter(x=>x.effectiveFrom<cutoff),
   {effectiveFrom:cutoff,rule:parsed.rule,dueRule:parsed.dueRule,task:parsed.task,version:version+1}]};
  const impacted:string[]=[];
  for(const identity of Object.keys(draft.ledger.overrides)){
   const [id,nominal]=JSON.parse(identity) as [string,string];
   if(id!==source.id||nominal<cutoff)continue;
   const page=previewBauSchedule(draft,candidate,{start:nominal,endExclusive:shiftCalendarDate(nominal,1)},bangkokDay(now));
   if(!page.items.length)impacted.push(nominal);
  }
  return {candidate,impacted:impacted.sort()};
 }
 async changeFuture(
  actorId:string,requestId:string,scheduleId:string,version:number,effectiveFrom:string,
  changes:unknown,reason:string,now=new Date().toISOString(),
 ):Promise<{id:string;version:number}> {
  const cutoff=requiredBauDate(effectiveFrom),input=record(changes),explanation=text(reason,'Future change reason',2000);
  if(!Object.keys(input).some(x=>['rule','dueRule','task'].includes(x))||Object.keys(input).some(x=>!['rule','dueRule','task','overrideDecisions'].includes(x)))fail('VALIDATION','Invalid Future change fields.');
  const decisions=input.overrideDecisions===undefined?{}:record(input.overrideDecisions);
  for(const [date,decision] of Object.entries(decisions)){
   requiredBauDate(date);
   if(decision!=='RETAIN'&&decision!=='CANCEL')fail('VALIDATION','Choose RETAIN or CANCEL for each affected override.');
  }
  return this.editSchedule(actorId,requestId,scheduleId,version,'FUTURE',{cutoff,changes:input,reason:explanation},now,(draft,source)=>{
   const {candidate,impacted}=this.futureCandidate(draft,source,version,cutoff,input,actorId,now);
   const choices=Object.keys(decisions).sort();
   if(choices.length!==impacted.length||choices.some((date,index)=>date!==impacted[index])){
    fail('OVERRIDE_IMPACT','Review retain/cancel decisions for the exact affected overrides before applying Future: '+impacted.join(', '),409);
   }
   const retained=impacted.filter(date=>decisions[date]==='RETAIN');
   if(retained.length)candidate.segments.at(-1)!.retainedDates=retained;
   for(const nominal of impacted)if(decisions[nominal]==='CANCEL')delete draft.ledger.overrides[key(source.id,nominal)];
   Object.assign(source,candidate);
  });
 }
 async list(actorId:string,query:unknown={}):Promise<BauScheduleList> {
  const filters=normalizeBauListQuery(query);
  return this.store.read(draft=>{
   const reader=actorScope(draft.state.access,activeActor(draft.state,actorId));
   if(filters.teamId&&!visible(draft.state,actorId,filters.teamId))fail('FORBIDDEN','BAU Team filter is outside your scope.',403);
   if(filters.ownerId&&!canReadMember(draft.state,reader,filters.ownerId))fail('FORBIDDEN','BAU owner filter is outside your scope.',403);
   if(filters.workstream&&!canReadTask(draft.state,reader,{workstream:filters.workstream}))fail('FORBIDDEN','BAU workstream filter is outside your scope.',403);
   const matches=Object.values(draft.ledger.schedules).filter(row=>visible(draft.state,actorId,row.teamId))
    .filter(row=>(!filters.teamId||row.teamId===filters.teamId)&&(!filters.ownerId||row.ownerId===filters.ownerId)
     &&(!filters.workstream||row.task.workstream===filters.workstream)&&(!filters.status||row.status===filters.status))
    .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
   const items=matches.slice(filters.offset,filters.offset+filters.limit)
    .map(source=>bauCard(draft,source,actorId,manager(draft.state,actorId,source.teamId)));
   return {checkedAt:new Date().toISOString(),sourceState:'AVAILABLE',items,total:matches.length,limit:filters.limit,offset:filters.offset};
  });
 }
 async editorContext(actorId:string,teamId:string,now=new Date().toISOString()):Promise<BauEditorContext> {
  const team=identifier(teamId);
  return this.store.read(draft=>{
   if(!visible(draft.state,actorId,team))fail('FORBIDDEN','BAU editor context is outside your Team.',403);
   return bauEditorContext(draft,actorId,team,manager(draft.state,actorId,team),now);
  });
 }
 async detail(actorId:string,scheduleId:string,now=new Date().toISOString()):Promise<BauScheduleDetail> {
  const id=identifier(scheduleId);
  return this.store.read(draft=>{
   const source=draft.ledger.schedules[id];
   if(!source)fail('NOT_FOUND','Recurring schedule not found.',404);
   if(!visible(draft.state,actorId,source.teamId))fail('FORBIDDEN','BAU schedule outside current Team.',403);
   return bauDetail(draft,source,actorId,manager(draft.state,actorId,source.teamId),now);
  });
 }
 async history(actorId:string,scheduleId:string,query:unknown={},now=new Date().toISOString()):Promise<{checkedAt:string;items:BauScheduleDetail[];total:number;limit:number;offset:number}> {
  const id=identifier(scheduleId),raw=record(query);
  if(Object.keys(raw).some(key=>!['limit','offset'].includes(key)))fail('VALIDATION','Invalid BAU history query.');
  const {limit,offset}=normalizeBauListQuery(raw);
  if(!this.store.readHistory)fail('DEPENDENCY_UNAVAILABLE','Recurring BAU history is unavailable.',503);
  return this.store.readHistory(id,{limit,offset},(draft,history)=>{
   const current=draft.ledger.schedules[id];
   if(!current)fail('NOT_FOUND','Recurring schedule not found.',404);
   if(!visible(draft.state,actorId,current.teamId))fail('FORBIDDEN','BAU history outside current Team.',403);
   if(history.total!==current.version)fail('STATE_DATA','Recurring BAU history is incomplete.',503);
   const items=history.items.map(entry=>{
    if(entry.schedule.id!==id||entry.schedule.teamId!==current.teamId)fail('STATE_DATA','Invalid BAU version identity.',503);
    const detail=bauDetail({...draft,ledger:{...draft.ledger,overrides:entry.overrides}},entry.schedule,actorId,false,now);
    return {...detail,capabilities:{manage:false,confirm:false}};
   });
   return {checkedAt:now,items,total:history.total,limit,offset};
  });
 }
 async previewDefinition(actorId:string,definition:unknown,window:{start:string;endExclusive:string},now=new Date().toISOString(),page:BauOccurrencePageOptions={limit:12}):Promise<BauDefinitionPreview> {
  return this.store.read(draft=>{
   const team=identifier(record(definition).teamId);
   if(!manager(draft.state,actorId,team))fail('FORBIDDEN','Only Team PM or Workspace Admin may preview new templates.',403);
   const parsed=validateSchedule(draft.state,definition,actorId),calendarVersion=getCalendar(draft.state).version;
   const source:BauSchedule={...parsed,status:'ACTIVE',version:1,calendarVersion,createdBy:actorId,createdAt:now,updatedAt:now,
    segments:[{effectiveFrom:parsed.rule.anchor,rule:parsed.rule,dueRule:parsed.dueRule,task:parsed.task,version:1}]};
   const raw=previewBauSchedule(draft,source,window,bangkokDay(now),page);
   return {...bauRows(draft,source,actorId,true,raw,now,true),definition:parsed};
  });
 }
 async previewFuture(actorId:string,scheduleId:string,version:number,effectiveFrom:string,changes:unknown,
  window:{start:string;endExclusive:string},now=new Date().toISOString(),page:BauOccurrencePageOptions={limit:12}):Promise<BauFuturePreview> {
  const id=identifier(scheduleId),cutoff=requiredBauDate(effectiveFrom),input=record(changes);
  if(!Number.isSafeInteger(version)||version<1)fail('VALIDATION','Invalid schedule version.');
  return this.store.read(draft=>{
   const source=draft.ledger.schedules[id];
   if(!source)fail('NOT_FOUND','Recurring schedule not found.',404);
   if(!manager(draft.state,actorId,source.teamId))fail('FORBIDDEN','Only Team PM or Workspace Admin may preview Future changes.',403);
   if(source.version!==version||source.status==='ARCHIVED')fail('CONFLICT','Recurring schedule was changed or archived.',409);
   const {candidate,impacted}=this.futureCandidate(draft,source,version,cutoff,input,actorId,now);
   const raw=previewBauSchedule(draft,candidate,window,bangkokDay(now),page);
   return {...bauRows(draft,candidate,actorId,true,raw,now,true),version,effectiveFrom:cutoff,
    impacted:impacted.map(originalRecurrenceId=>({originalRecurrenceId,
     skipped:Boolean(draft.ledger.overrides[key(id,originalRecurrenceId)].skipped),
     reason:draft.ledger.overrides[key(id,originalRecurrenceId)].reason}))};
  });
 }
 async receipt(actorId:string,requestId:string):Promise<unknown> {
  const request=rid(requestId);
  return this.store.read(draft=>{
   activeActor(draft.state,actorId);
   const identity=key(actorId,request),stored=draft.ledger.receipts[identity];
   if(!Object.hasOwn(draft.ledger.receipts,identity))fail('NOT_FOUND','BAU request receipt not found.',404);
   const saved=requireBauReceipt(stored);
   const schedule=draft.ledger.schedules[saved.scheduleId];
   if(!schedule||!visible(draft.state,actorId,schedule.teamId))fail('FORBIDDEN','BAU receipt outside current Team.',403);
   if(saved.binding)fail('BOUND_RECEIPT_REQUIRED','Use the original bound BAU command to recover this result.',503);
   if(saved.action==='CONFIRM'){
    const result=saved.result as BauGeneratedOccurrence[];
    if(!Array.isArray(result))fail('STATE_DATA','Invalid BAU receipt.',503);
    for(const row of result)requireGeneratedTaskRead(draft.state,actorId,row);
   }
   return {action:saved.action,scheduleId:saved.scheduleId,result:saved.result};
  });
 }
 async preview(actorId:string,scheduleId:string,window:{start:string;endExclusive:string},now=new Date().toISOString(),page:BauOccurrencePageOptions={}):Promise<BauPreview> {
  const sched=identifier(scheduleId);
  return this.store.read(draft=>{
   const source=draft.ledger.schedules[sched];
   if(!source)fail('NOT_FOUND','Recurring schedule not found.',404);
   if(!visible(draft.state,actorId,source.teamId))fail('FORBIDDEN','BAU schedule outside current Team.',403);
   const calendar=getCalendar(draft.state);
   const summary=previewBauSchedule(draft,source,window,bangkokDay(now),page);
   const view=bauRows(draft,source,actorId,manager(draft.state,actorId,source.teamId),summary,now);
   const tokenData:PreviewToken={actorId,scope:this.store.scope,scheduleId:sched,version:source.version,
     calendarVersion:calendar.version,window,page:{limit:page.limit??100,...(page.after?{after:page.after}:{})},keys:summary.items.map(x=>x.originalRecurrenceId),exp:Date.parse(now)+10*60000};
   const body=Buffer.from(JSON.stringify(tokenData)).toString('base64url');
   return {...view,version:source.version,token:body+'.'+this.sign(body)};
  });
 }
 async confirm(actorId:string,input:unknown,now=new Date().toISOString()):Promise<BauGeneratedOccurrence[]> {
  const c=record(input);
  if(Object.keys(c).some(x=>!['requestId','scheduleId','expectedVersion','previewToken','selected','catchUpReason'].includes(x)))fail('VALIDATION','Unknown BAU Confirm parameter.');
  const ridValue=rid(c.requestId),scheduleId=identifier(c.scheduleId),version=c.expectedVersion;
  if(!Number.isSafeInteger(version)||Number(version)<1)fail('VALIDATION','Invalid schedule version.');
  if(!Array.isArray(c.selected)||!c.selected.length||c.selected.length>100)fail('VALIDATION','Select 1–100 occurrences.');
  const selected=(c.selected as unknown[]).map(x=>{if(typeof x!=='string'||!dateOnly(x))fail('VALIDATION','Invalid original recurrence date.');return x as string;});
  if(new Set(selected).size!==selected.length)fail('VALIDATION','Duplicate selected BAU occurrence.');
  const catchUpReason=c.catchUpReason===undefined?'':text(c.catchUpReason,'catch-up reason',2000,true);
  const rawToken=this.parseToken(c.previewToken as string),hash=checksum({scheduleId,version,selected,catchUpReason});
  return this.store.transact(async draft=>{
   const source=draft.ledger.schedules[scheduleId];
   if(!source)fail('NOT_FOUND','Recurring schedule not found.',404);
   confirmAllowed(draft.state,actorId,source);
   const identity=key(actorId,ridValue),existing=draft.ledger.receipts[identity];
   if(Object.hasOwn(draft.ledger.receipts,identity)){
    const receipt=legacyReceipt(existing);
    if(receipt.hash!==hash||receipt.action!=='CONFIRM'||receipt.scheduleId!==scheduleId)fail('IDEMPOTENCY_CONFLICT','BAU request payload differs.',409);
    const result=receipt.result as BauGeneratedOccurrence[];
    if(!Array.isArray(result))fail('STATE_DATA','Invalid generated occurrence receipt.',503);
    for(const occurrence of result)requireGeneratedTaskRead(draft.state,actorId,occurrence);
    return clone(result);
   }
   if(source.status!=='ACTIVE'||source.version!==version)fail('CONFLICT','BAU schedule is not active/current.',409);
   const cal=getCalendar(draft.state),date=bangkokDay(now);
   if(rawToken.actorId!==actorId||rawToken.scope!==this.store.scope||rawToken.scheduleId!==scheduleId||
     rawToken.version!==source.version||rawToken.calendarVersion!==cal.version||
     !Number.isFinite(rawToken.exp)||rawToken.exp<Date.parse(now))fail('TOKEN_EXPIRED','Refresh the BAU preview.',409);
   // Confirm the exact nominal slots using the same versioned segments and overrides as Preview.
   const fresh=previewBauSchedule(draft,source,rawToken.window,date,rawToken.page);
   const available=new Map(fresh.items.map(item=>[item.originalRecurrenceId,item]));
   let state=draft.state;
   const output:BauGeneratedOccurrence[]=[];
   for(const keyOfCycle of selected){
    if(!rawToken.keys.includes(keyOfCycle))fail('TOKEN_INVALID','Selected occurrence not in preview.',400);
    const row=available.get(keyOfCycle);
    if(!row||row.status==='FUTURE')fail('FUTURE','Cannot generate before occurrence start.',409);
    if(row.status==='SKIPPED')fail('SKIPPED','A skipped occurrence cannot generate a Task.',409);
    if(row.status==='BLOCKED')fail('CONFLICT','This occurrence is not eligible for confirmation.',409);
    confirmAllowed(state,actorId,source,row.task);
    if(row.status==='OVERDUE_UNCREATED'){
     if(!catchUpReason)fail('VALIDATION','Overdue catch-up requires a reason.');
     if(!manager(state,actorId,source.teamId))fail('FORBIDDEN','Only a Team PM or Workspace Admin may confirm overdue catch-up.',403);
    }
    const compound=key(scheduleId,keyOfCycle),prior=draft.ledger.occurrences[compound];
    if(prior){
     requireGeneratedTaskRead(state,actorId,prior);
     output.push(clone(prior));continue;
    }
    validateSchedule(state,bauDefinition(source,row.task),actorId);
    const taskFields={...row.task,plannedStartDate:row.startDate,dueDate:row.dueDate,workType:'BAU' as const};
    const innerRequest='bau_'+checksum([scheduleId,keyOfCycle]).slice(0,38);
    const applied=applyCommand(state,actorId,{requestId:innerRequest,command:{type:'CREATE_TASK',fields:taskFields}},now);
    state=applied.state;
    const occurrence:BauGeneratedOccurrence={scheduleId,originalRecurrenceId:keyOfCycle,
      taskId:applied.result.id,dueDate:row.dueDate,createdBy:actorId,createdAt:now,calendarVersion:cal.version};
    draft.ledger.occurrences[compound]=occurrence;
    output.push(clone(occurrence));
   }
   draft.state=state;
   draft.ledger.receipts[identity]={hash,action:'CONFIRM',scheduleId,result:clone(output)};
   return output;
  });
 }
}
