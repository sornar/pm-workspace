import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {actorScope,canReadMember,canReadTask} from '../src/domain/access.ts';
import {activeActor,applyCommand} from '../src/domain/engine.ts';
import {getCalendar,shiftCalendarDate} from '../src/domain/work-calendar.ts';
import {bauDueDate} from '../src/domain/bau-recurrence.ts';
import {validateBauSchedule as validateSchedule} from './bau-validation.ts';
import {normalizeBauListQuery,type BauScheduleList,type BauScheduleDetail,type BauEditorContext,type BauPreview,type BauDefinitionPreview,type BauFuturePreview} from '../src/domain/bau-view.ts';
import {bauCard,bauDetail,bauEditorContext,bauRows,bauDefinition} from './bau-read-view.ts';
import {previewBauSchedule,requiredBauDate,type BauOccurrencePageOptions} from './bau-schedule-preview.ts';
import {dateOnly,fail,identifier,record,text} from '../src/domain/validation.ts';
import type {State} from '../src/domain/model.ts';
import {cutoverRecoveryPrincipal,holdCutover,knownCutoverRejection,type CutoverRejection,type KpiWriteIntent,type WriteCutover} from './write-cutover.ts';

import type {BauStatus,BauTaskTemplate,BauSchedule,BauGeneratedOccurrence,BauOverride} from '../src/domain/bau-model.ts';
export type {BauStatus,BauTaskTemplate,BauScheduleDefinition,BauScheduleSegment,BauSchedule,BauGeneratedOccurrence,BauOverride} from '../src/domain/bau-model.ts';
export type BauReceipt={hash:string;action:string;scheduleId:string;result:unknown};
export interface BauLedger {schedules:Record<string,BauSchedule>;occurrences:Record<string,BauGeneratedOccurrence>;receipts:Record<string,BauReceipt>;overrides:Record<string,BauOverride>}
export interface BauSnapshot {state:State;ledger:BauLedger}
export interface BauHistoryEntry {schedule:BauSchedule;overrides:Record<string,BauOverride>;}
export interface BauHistoryData {items:BauHistoryEntry[];total:number;}
export interface BauHistoryPage {limit:number;offset:number;}
type ReadBauTaskReceipt=(actorId:string,requestId:string)=>Promise<boolean>;
export interface BauStore {
 readonly scope:string;
 readonly cutover?:WriteCutover;
 read<T>(work:(draft:BauSnapshot)=>T|Promise<T>):Promise<T>;
 readHistory?<T>(scheduleId:string,page:BauHistoryPage,work:(draft:BauSnapshot,history:BauHistoryData)=>T|Promise<T>):Promise<T>;
 transact<T>(work:(draft:BauSnapshot,claimWrite?:()=>Promise<void>,readTaskReceipt?:ReadBauTaskReceipt)=>Promise<T>,intent?:KpiWriteIntent):Promise<T>;
}
type BauEditOperation='THIS'|'SKIP'|'FUTURE';
type BauRejectionTarget={operation:'SAVE'|'STATE'|BauEditOperation|'CONFIRM';scheduleId:string;teamId:string;authorityHash?:string};
type PreparedBauCommand<T>={replay:T}|{target:BauRejectionTarget;reserveRecovery?:boolean;apply:(readTaskReceipt?:ReadBauTaskReceipt)=>T|Promise<T>};
const recoveryOperations=new Set<string>(['SAVE','STATE','THIS','SKIP','FUTURE','CONFIRM']);
const clone=<T>(value:T):T=>structuredClone(value);
const key=(a:string,b:string)=>JSON.stringify([a,b]);
const checksum=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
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
function sameTarget(current:BauRejectionTarget,saved:CutoverRejection):boolean{
 return current.operation===saved.operation&&current.scheduleId===saved.scheduleId&&current.teamId===saved.teamId;
}
function sameRecoveryTarget(current:BauRejectionTarget,saved:CutoverRejection):boolean{
 return sameTarget(current,saved)&&current.authorityHash===saved.authorityHash;
}
function confirmRecoveryAuthority(draft:BauSnapshot,actorId:string,schedule:BauSchedule,now:string,secret:string,scope:string){
 if(!visible(draft.state,actorId,schedule.teamId))return undefined;
 const asManager=manager(draft.state,actorId,schedule.teamId);
 if(!asManager&&schedule.ownerId!==actorId)return undefined;
 try{
  const calendarVersion=getCalendar(draft.state).version,memberDay=asManager?null:bangkokDay(now);
  const fingerprint=['pm-bau-confirm-recovery-v1',scope,actorId,schedule.id,schedule.version,schedule.ownerId,
   schedule.teamId,schedule.status,calendarVersion,asManager?'manager':'member',memberDay];
  return {calendarVersion,memberDay,hash:createHmac('sha256',secret).update(JSON.stringify(fingerprint)).digest('hex')};
 }catch{return undefined;}
}
function canRecoverRejection(draft:BauSnapshot,actorId:string,target:CutoverRejection,now:string,secret:string,scope:string):boolean{
 const {operation,teamId,scheduleId}=target;
 if(!operation||!recoveryOperations.has(operation)||!teamId||!scheduleId)return false;
 const schedule=draft.ledger.schedules[scheduleId];
 if(schedule&&schedule.teamId!==teamId)return false;
 if(operation==='SAVE')return manager(draft.state,actorId,teamId);
 if(!schedule)return false;
 if(operation==='CONFIRM')return Boolean(target.authorityHash&&
  confirmRecoveryAuthority(draft,actorId,schedule,now,secret,scope)?.hash===target.authorityHash);
 return manager(draft.state,actorId,teamId);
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
 constructor(state:State,scope:string) {this.scope=scope;this.value={state:clone(state),ledger:{schedules:{},occurrences:{},receipts:{},overrides:{}}};}
 snapshot():State{return clone(this.value.state);}
 occurrences():BauGeneratedOccurrence[]{return clone(Object.values(this.value.ledger.occurrences));}
 mutateState(change:(state:State)=>void):void {change(this.value.state);}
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
   const next=clone(this.value),result=await work(next),changes:Array<[string,BauHistoryEntry]>=[];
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
function matchesConfirmToken(token:PreviewToken,actorId:string,scope:string,schedule:BauSchedule,calendarVersion:number):boolean {
 return token.actorId===actorId&&token.scope===scope&&token.scheduleId===schedule.id&&token.version===schedule.version&&
  token.calendarVersion===calendarVersion&&Number.isFinite(token.exp);
}
export class BauService {
 private store:BauStore;
 private secret:string;
 private recoverySession?:{actorId:string;subject:string};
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
  const bound=new BauService({scope:store.scope,cutover:store.cutover,
   read:work=>store.read(draft=>{verify(draft);return work(draft);}),
   ...(store.readHistory?{readHistory:<T>(id:string,page:BauHistoryPage,work:(draft:BauSnapshot,history:BauHistoryData)=>T|Promise<T>)=>
    store.readHistory!(id,page,(draft,history)=>{verify(draft);return work(draft,history);})}:{}),
   transact:(work,intent)=>store.transact((draft,claimWrite,readTaskReceipt)=>{verify(draft);return work(draft,claimWrite,readTaskReceipt);},intent),
  },this.secret);
  bound.recoverySession={actorId,subject};
  return bound;
 }
 private principal(actorId:string):string|undefined{
  const session=this.recoverySession;
  return session?.actorId===actorId&&session.subject?cutoverRecoveryPrincipal(this.secret,actorId,session.subject):undefined;
 }
 private async recoverRejection(actorId:string,requestId:string,principalHash:string,now:string,
  command?:{digest:string;target:BauRejectionTarget;authorized:(draft:BauSnapshot)=>boolean}):Promise<void>{
  const recovered=await this.store.cutover?.recoverRejected?.('bau',actorId,requestId,principalHash,command?.digest);
  if(!recovered||command&&!sameRecoveryTarget(command.target,recovered))return;
  // The cutover lookup releases its connection before the freshly authorized BAU read.
  const allowed=await this.store.read(draft=>canRecoverRejection(draft,actorId,recovered,now,this.secret,this.store.scope)&&
   (!command||command.authorized(draft)));
  if(allowed)knownCutoverRejection();
 }
 private async command<T>(actorId:string,requestId:string,digest:string,
  prepare:(draft:BauSnapshot,forRecovery?:boolean)=>PreparedBauCommand<T>,now=new Date().toISOString()):Promise<T> {
  const cutover=this.store.cutover,intent:KpiWriteIntent={lane:'bau',actorId,requestId,digest};
  let reservedTarget:BauRejectionTarget|undefined;
  if(cutover){
   const principalHash=this.principal(actorId);
   const inspect=()=>this.store.read<{replay:T}|{target:BauRejectionTarget;reserveRecovery?:boolean}>(draft=>{
    const prepared=prepare(draft,Boolean(principalHash));
    return 'replay' in prepared?prepared:{target:prepared.target,reserveRecovery:prepared.reserveRecovery};
   });
   const prior=await inspect();
   if('replay' in prior)return prior.replay;
   reservedTarget=prior.target;
   const canRecover=principalHash&&(prior.target.operation!=='CONFIRM'||prior.target.authorityHash);
   if(canRecover)await this.recoverRejection(actorId,requestId,principalHash,now,{
    digest,target:prior.target,authorized:draft=>{
     const current=prepare(draft,true);
     return 'target' in current&&sameRecoveryTarget(current.target,prior.target);
    },
   });
   const decision=canRecover&&prior.reserveRecovery!==false?await cutover.reserve(intent,{...prior.target,principalHash})
    :await cutover.reserve(intent);
   if(decision==='committed'){
    const saved=await inspect();
    if(!('replay' in saved))holdCutover();
    return saved.replay;
   }
   if(decision==='conflict')fail('IDEMPOTENCY_CONFLICT','BAU request ID payload differs.',409);
   if(decision!=='reserved')holdCutover();
  }
  return this.store.transact(async(draft,claimWrite,readTaskReceipt)=>{
   const prepared=prepare(draft);
   if('replay' in prepared)return prepared.replay;
   if(cutover){
    if(!claimWrite||reservedTarget&&!sameTarget(prepared.target,reservedTarget))holdCutover();
    await claimWrite();
   }
   return prepared.apply(readTaskReceipt);
  },cutover?intent:undefined);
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
 async saveSchedule(actorId:string,requestId:string,definition:unknown,now=new Date().toISOString()):Promise<{id:string;version:number}> {
  const id=rid(requestId),hash=checksum(definition);
  return this.command<{id:string;version:number}>(actorId,id,hash,draft=>{
   const parsed=validateSchedule(draft.state,definition,actorId),actor=activeActor(draft.state,actorId);
   if(!manager(draft.state,actorId,parsed.teamId))fail('FORBIDDEN','Only Team PM or Workspace Admin can manage BAU schedules.',403);
   const identity=key(actorId,id),previous=draft.ledger.receipts[identity];
   if(previous){if(previous.hash!==hash)fail('IDEMPOTENCY_CONFLICT','BAU request ID payload differs.',409);return {replay:clone(previous.result as {id:string;version:number})};}
   return {target:{operation:'SAVE',scheduleId:parsed.id,teamId:parsed.teamId},apply:()=>{
    if(draft.ledger.schedules[parsed.id])fail('CONFLICT','BAU schedule ID exists.',409);
    const result={id:parsed.id,version:1};
    draft.ledger.schedules[parsed.id]={...parsed,status:'DRAFT',version:1,calendarVersion:getCalendar(draft.state).version,
      segments:[{effectiveFrom:parsed.rule.anchor,rule:clone(parsed.rule),dueRule:clone(parsed.dueRule),task:clone(parsed.task),version:1}],
      createdBy:actor.id,createdAt:now,updatedAt:now};
    draft.ledger.receipts[identity]={hash,action:'SAVE',scheduleId:parsed.id,result};
    return result;
   }};
  });
 }
 async setStatus(actorId:string,requestId:string,scheduleId:string,version:number,status:BauStatus,now=new Date().toISOString()):Promise<{id:string;version:number}> {
  const id=rid(requestId),sched=identifier(scheduleId);
  if(!['ACTIVE','PAUSED','ARCHIVED'].includes(status)||!Number.isSafeInteger(version)||version<1)fail('VALIDATION','Invalid BAU state transition.');
  const hash=checksum({sched,version,status});
  return this.command<{id:string;version:number}>(actorId,id,hash,draft=>{
   const source=draft.ledger.schedules[sched];
   if(!source)fail('NOT_FOUND','Recurring schedule not found.',404);
   if(!manager(draft.state,actorId,source.teamId))fail('FORBIDDEN','BAU management forbidden.',403);
   const identity=key(actorId,id),previous=draft.ledger.receipts[identity];
   if(previous){if(previous.hash!==hash)fail('IDEMPOTENCY_CONFLICT','BAU request ID payload differs.',409);return {replay:clone(previous.result as {id:string;version:number})};}
   return {target:{operation:'STATE',scheduleId:sched,teamId:source.teamId},apply:()=>{
    if(source.version!==version||source.status==='ARCHIVED')fail('CONFLICT','Recurring schedule was changed.',409);
    const result={id:sched,version:version+1};
    draft.ledger.schedules[sched]={...source,status,version:result.version,updatedAt:now};
    draft.ledger.receipts[identity]={hash,action:'STATE',scheduleId:sched,result};
    return result;
   }};
  });
 }
 private async editSchedule(
  actorId:string,requestId:string,scheduleId:string,version:number,action:BauEditOperation,payload:unknown,now:string,
  edit:(draft:BauSnapshot,source:BauSchedule)=>void,
 ):Promise<{id:string;version:number}> {
  const request=rid(requestId),sched=identifier(scheduleId);
  if(!Number.isSafeInteger(version)||version<1)fail('VALIDATION','Invalid schedule version.');
  const hash=checksum({action,sched,version,payload});
  return this.command<{id:string;version:number}>(actorId,request,hash,draft=>{
   const source=draft.ledger.schedules[sched];
   if(!source)fail('NOT_FOUND','Recurring schedule not found.',404);
   if(!manager(draft.state,actorId,source.teamId))fail('FORBIDDEN','Only Team PM or Workspace Admin may change recurring work.',403);
   const identity=key(actorId,request),previous=draft.ledger.receipts[identity];
   if(previous){
    if(previous.hash!==hash||previous.action!==action)fail('IDEMPOTENCY_CONFLICT','BAU request ID payload differs.',409);
    return {replay:clone(previous.result as {id:string;version:number})};
   }
   return {target:{operation:action,scheduleId:sched,teamId:source.teamId},apply:()=>{
    if(source.version!==version||source.status==='ARCHIVED')fail('CONFLICT','Recurring schedule was changed or archived.',409);
    edit(draft,source);
    source.version=version+1;source.updatedAt=now;
    source.calendarVersion=getCalendar(draft.state).version;
    const result={id:sched,version:source.version};
    draft.ledger.receipts[identity]={hash,action,scheduleId:sched,result};
    return result;
   }};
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
 async receipt(actorId:string,requestId:string,now=new Date().toISOString()):Promise<unknown> {
  const request=rid(requestId);
  const receipt=await this.store.read(draft=>{
   activeActor(draft.state,actorId);
   const saved=draft.ledger.receipts[key(actorId,request)];
   if(!saved)return undefined;
   const schedule=draft.ledger.schedules[saved.scheduleId];
   if(!schedule||!visible(draft.state,actorId,schedule.teamId))fail('FORBIDDEN','BAU receipt outside current Team.',403);
   if(saved.action==='CONFIRM'){
    const result=saved.result as BauGeneratedOccurrence[];
    if(!Array.isArray(result))fail('STATE_DATA','Invalid BAU receipt.',503);
    for(const row of result)requireGeneratedTaskRead(draft.state,actorId,row);
   }
   return {action:saved.action,scheduleId:saved.scheduleId,result:saved.result};
  });
  if(receipt)return receipt;
  const principalHash=this.principal(actorId);
  if(principalHash)await this.recoverRejection(actorId,request,principalHash,now);
  if(await this.store.cutover?.missingOutcomeHeld('bau',actorId,request))holdCutover();
  return fail('NOT_FOUND','BAU request receipt not found.',404);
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
  return this.command<BauGeneratedOccurrence[]>(actorId,ridValue,hash,(draft,forRecovery)=>{
   const source=draft.ledger.schedules[scheduleId];
   if(!source)fail('NOT_FOUND','Recurring schedule not found.',404);
   confirmAllowed(draft.state,actorId,source);
   const identity=key(actorId,ridValue),existing=draft.ledger.receipts[identity];
   if(existing){
    if(existing.hash!==hash||existing.action!=='CONFIRM'||existing.scheduleId!==scheduleId)fail('IDEMPOTENCY_CONFLICT','BAU request payload differs.',409);
    const result=existing.result as BauGeneratedOccurrence[];
    if(!Array.isArray(result))fail('STATE_DATA','Invalid generated occurrence receipt.',503);
    for(const occurrence of result)requireGeneratedTaskRead(draft.state,actorId,occurrence);
    return {replay:clone(result)};
   }
   const target:BauRejectionTarget={operation:'CONFIRM',scheduleId,teamId:source.teamId};
   let reserveRecovery:boolean|undefined;
   if(forRecovery){
    const authority=confirmRecoveryAuthority(draft,actorId,source,now,this.secret,this.store.scope);
    if(authority?.memberDay===null)target.authorityHash=authority.hash;
    if(authority?.memberDay&&source.status==='ACTIVE'&&source.version===version&&
      matchesConfirmToken(rawToken,actorId,this.store.scope,source,authority.calendarVersion)){
     try{
      const fresh=previewBauSchedule(draft,source,rawToken.window,authority.memberDay,rawToken.page);
      // A member recovery marker requires affirmative evidence for every chosen slot.
      const owned=new Set(fresh.items.filter(row=>row.status==='ELIGIBLE'&&row.task.ownerId===actorId&&
       row.task.requiresReview===false).map(row=>row.originalRecurrenceId));
      if(selected.every(slot=>owned.has(slot)&&rawToken.keys.includes(slot))){
       target.authorityHash=authority.hash;
       // An expired signed preview can check an existing marker on the same day.
       reserveRecovery=rawToken.exp>=Date.parse(now);
      }
     }catch{/* Preserve the native Confirm validation when the preview cannot prove recovery authority. */}
    }
   }
   return {target,reserveRecovery,apply:async readTaskReceipt=>{
    if(source.status!=='ACTIVE'||source.version!==version)fail('CONFLICT','BAU schedule is not active/current.',409);
    const cal=getCalendar(draft.state),date=bangkokDay(now);
    if(!matchesConfirmToken(rawToken,actorId,this.store.scope,source,cal.version)||rawToken.exp<Date.parse(now))
     fail('TOKEN_EXPIRED','Refresh the BAU preview.',409);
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
     // Only an existing occurrence can prove a prior Task belongs to this BAU slot.
     if(state.activity.some(event=>event.actorId===actorId&&event.requestId===innerRequest)||
      await readTaskReceipt?.(actorId,innerRequest))fail('IDEMPOTENCY_CONFLICT','BAU request ID is already in use.',409);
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
   }};
  },now);
 }
}
