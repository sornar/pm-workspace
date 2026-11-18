import {dateOnly,fail,identifier,record,text} from './validation.ts';
import {parseBauRule,parseBauDueRule} from './bau-recurrence.ts';
import type {BauScheduleDefinition,BauTaskTemplate,BauFutureChanges,BauOverride,BauGeneratedOccurrence} from './bau-model.ts';

export type BauCommand=
 |{type:'SAVE_BAU_SCHEDULE';definition:BauScheduleDefinition}
 |{type:'SET_BAU_SCHEDULE_STATE';scheduleId:string;version:number;status:'ACTIVE'|'PAUSED'|'ARCHIVED'}
 |{type:'OVERRIDE_BAU_OCCURRENCE';scheduleId:string;version:number;originalRecurrenceId:string;changes:Omit<BauOverride,'reason'|'skipped'>;reason:string}
 |{type:'SKIP_BAU_OCCURRENCE';scheduleId:string;version:number;originalRecurrenceId:string;reason:string}
 |{type:'CHANGE_BAU_FUTURE';scheduleId:string;version:number;effectiveFrom:string;changes:BauFutureChanges;reason:string}
 |{type:'CONFIRM_BAU_OCCURRENCES';scheduleId:string;expectedVersion:number;previewToken:string;selected:string[];catchUpReason?:string};
export interface BauEnvelope {requestId:string;command:BauCommand;}
export type BauWriteResult={id:string;version:number}|BauGeneratedOccurrence[];
export type BauOutcome={status:'unfinished'}|{status:'completed';result:BauWriteResult};
export type BauBoundOutcome=
 |{status:'unfinished'|'legacy_unbound';requestId:string;actorId:string;workspaceId:string}
 |{status:'completed';requestId:string;actorId:string;workspaceId:string;bindingVersion:1;commandHash:string;result:BauWriteResult}
 |{status:'rejected';requestId:string;actorId:string;workspaceId:string;bindingVersion:1;commandHash:string;error:{code:string;status:number}};
const exact=(input:Record<string,unknown>,fields:readonly string[])=>{
 if(Object.keys(input).some(key=>!fields.includes(key)))fail('VALIDATION','Unknown recurring BAU field.');
};
const date=(value:unknown)=>{const parsed=dateOnly(value);if(!parsed)fail('VALIDATION','A recurrence date is required.');return parsed;};
const version=(value:unknown)=>{if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1)fail('VALIDATION','Invalid BAU version.');return value;};
function template(value:unknown):BauTaskTemplate {
 const row=record(value);exact(row,['title','description','workstream','projectId','ownerId','priority','estimatedHours','requiresReview']);
 text(row.title,'Task title',180);text(row.description,'Description',4000,true);
 identifier(row.workstream);identifier(row.ownerId);if(row.projectId!=='')identifier(row.projectId);
 if(typeof row.priority!=='string'||!['LOW','NORMAL','HIGH','URGENT'].includes(row.priority))fail('VALIDATION','Invalid BAU priority.');
 if(typeof row.estimatedHours!=='number'||!Number.isFinite(row.estimatedHours)||row.estimatedHours<=0||row.estimatedHours>100000||typeof row.requiresReview!=='boolean')fail('VALIDATION','Invalid BAU task fields.');
 return structuredClone(row as unknown as BauTaskTemplate);
}
export function parseBauDefinition(value:unknown):BauScheduleDefinition {
 const row=record(value);exact(row,['id','teamId','ownerId','task','rule','dueRule']);
 identifier(row.id);identifier(row.teamId);identifier(row.ownerId);template(row.task);parseBauRule(row.rule);parseBauDueRule(row.dueRule);
 return structuredClone(row as unknown as BauScheduleDefinition);
}
function future(value:unknown):BauFutureChanges {
 const row=record(value);exact(row,['rule','dueRule','task','overrideDecisions']);
 if(!Object.keys(row).some(key=>['rule','dueRule','task'].includes(key)))fail('VALIDATION','A Future change is required.');
 if(row.rule!==undefined)parseBauRule(row.rule);if(row.dueRule!==undefined)parseBauDueRule(row.dueRule);if(row.task!==undefined)template(row.task);
 if(row.overrideDecisions!==undefined)for(const [key,decision] of Object.entries(record(row.overrideDecisions))){
  date(key);if(decision!=='RETAIN'&&decision!=='CANCEL')fail('VALIDATION','Invalid override decision.');
 }
 return structuredClone(row as unknown as BauFutureChanges);
}
/** Strict browser journal boundary; contains intent only, never actor authority or a replacement ID. */
export function parseBauEnvelope(value:unknown):BauEnvelope {
 const raw=record(value);exact(raw,['requestId','command']);
 const requestId=identifier(raw.requestId);
 if(requestId.length<8||requestId.length>120)fail('VALIDATION','Stable BAU request ID required.');
 const row=record(raw.command),type=row.type;
 if(type==='SAVE_BAU_SCHEDULE'){
  exact(row,['type','definition']);parseBauDefinition(row.definition);
 }else if(type==='CONFIRM_BAU_OCCURRENCES'){
  exact(row,['type','scheduleId','expectedVersion','previewToken','selected','catchUpReason']);identifier(row.scheduleId);version(row.expectedVersion);
  text(row.previewToken,'Preview token',12000);
  if(!Array.isArray(row.selected)||!row.selected.length||row.selected.length>100)fail('VALIDATION','Choose 1–100 recurrence slots.');
  const selected=row.selected.map(date);if(new Set(selected).size!==selected.length)fail('VALIDATION','Duplicate recurrence slot.');
  if(row.catchUpReason!==undefined)text(row.catchUpReason,'Catch-up reason',1000);
 }else{
  identifier(row.scheduleId);version(row.version);
  if(type==='SET_BAU_SCHEDULE_STATE'){
   exact(row,['type','scheduleId','version','status']);
   if(typeof row.status!=='string'||!['ACTIVE','PAUSED','ARCHIVED'].includes(row.status))fail('VALIDATION','Invalid BAU state.');
  }else if(type==='OVERRIDE_BAU_OCCURRENCE'||type==='SKIP_BAU_OCCURRENCE'){
   exact(row,['type','scheduleId','version','originalRecurrenceId','reason',...(type==='OVERRIDE_BAU_OCCURRENCE'?['changes']:[])]);
   date(row.originalRecurrenceId);text(row.reason,'Reason',1000);
   if(type==='OVERRIDE_BAU_OCCURRENCE'){
    const changes=record(row.changes);exact(changes,['startDate','dueDate','title','ownerId']);
    if(!Object.keys(changes).length)fail('VALIDATION','A This change is required.');
    if(changes.startDate!==undefined)date(changes.startDate);if(changes.dueDate!==undefined)date(changes.dueDate);
    if(changes.title!==undefined)text(changes.title,'Task title',180);if(changes.ownerId!==undefined)identifier(changes.ownerId);
   }
  }else if(type==='CHANGE_BAU_FUTURE'){
   exact(row,['type','scheduleId','version','effectiveFrom','changes','reason']);
   date(row.effectiveFrom);text(row.reason,'Reason',1000);future(row.changes);
  }else fail('VALIDATION','Unknown BAU command.');
 }
 return {requestId,command:structuredClone(row as unknown as BauCommand)};
}
export const bauEnvelopeScheduleId=(envelope:BauEnvelope)=>envelope.command.type==='SAVE_BAU_SCHEDULE'
 ?identifier(envelope.command.definition.id):identifier(envelope.command.scheduleId);

export function verifyBauWriteResult(value:unknown,envelope:BauEnvelope):BauWriteResult {
 const command=envelope.command,scheduleId=bauEnvelopeScheduleId(envelope);
 if(command.type!=='CONFIRM_BAU_OCCURRENCES'){
  const row=record(value),expected=command.type==='SAVE_BAU_SCHEDULE'?1:command.version+1;
  if(row.id!==scheduleId||row.version!==expected)fail('INVALID_RESPONSE','The schedule write result is not confirmed.',503);
  return {id:scheduleId,version:expected};
 }
 if(!Array.isArray(value)||value.length!==command.selected.length)fail('INVALID_RESPONSE','The occurrence write result is not confirmed.',503);
 const keys=new Set<string>(),tasks=new Set<string>();
 for(const input of value){
  const row=record(input),nominal=date(row.originalRecurrenceId),taskId=identifier(row.taskId);
  if(row.scheduleId!==scheduleId||!command.selected.includes(nominal)||keys.has(nominal)||tasks.has(taskId))fail('INVALID_RESPONSE','Occurrence result identities differ.',503);
  date(row.dueDate);identifier(row.createdBy);
  if(typeof row.calendarVersion!=='number'||!Number.isSafeInteger(row.calendarVersion)||row.calendarVersion<0||typeof row.createdAt!=='string'||!Number.isFinite(Date.parse(row.createdAt)))fail('INVALID_RESPONSE','Invalid occurrence result metadata.',503);
  keys.add(nominal);tasks.add(taskId);
 }
 return structuredClone(value as BauGeneratedOccurrence[]);
}
