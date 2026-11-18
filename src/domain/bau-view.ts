import type {BauScheduleDefinition,BauScheduleSegment,BauTaskTemplate,BauStatus,BauOverride} from './bau-model.ts';
import {fail,identifier,record} from './validation.ts';

export interface BauListQuery {teamId?:string;ownerId?:string;workstream?:string;status?:BauStatus;limit?:number;offset?:number;}
export interface BauNormalizedListQuery extends BauListQuery {limit:number;offset:number;}
export interface BauPageOptions {limit?:number;after?:string;}
export type BauBlockedReason='REFERENCE_UNAVAILABLE'|'HIDDEN_REFERENCE'|'SCHEDULE_NOT_ACTIVE'|'FUTURE'
 |'MANAGER_REQUIRED'|'SELF_OWNER_REQUIRED'|'GENERATED'|'SKIPPED'|'DRAFT_PREVIEW';
export interface BauCapabilities {manage:boolean;confirm:boolean;}
export interface BauScheduleCard {
 id:string;teamId:string;title:string;status:BauStatus;version:number;
 ownerId:string|null;ownerName:string|null;taskOwnerId:string|null;
 workstream:string|null;workstreamName:string|null;
 capabilities:BauCapabilities;sourceState:'AVAILABLE'|'BLOCKED';blockedReasons:BauBlockedReason[];
}
export interface BauScheduleList {checkedAt:string;sourceState:'AVAILABLE';items:BauScheduleCard[];total:number;limit:number;offset:number;}
export interface BauEditorContext {
 checkedAt:string;sourceState:'AVAILABLE';teamId:string;calendarVersion:number;
 owners:Array<{id:string;name:string}>;
 workstreams:Array<{id:string;name:string;teamId:string}>;
 projects:Array<{id:string;title:string}>;
 capabilities:{manage:boolean};
}
export interface BauPublicSegment extends Omit<BauScheduleSegment,'task'> {task:BauTaskTemplate|null;}
export interface BauPublicOverride extends Omit<BauOverride,'ownerId'> {originalRecurrenceId:string;ownerId?:string|null;}
export interface BauScheduleDetail extends BauScheduleCard {
 checkedAt:string;calendarVersion:number;definition:BauScheduleDefinition|null;
 segments:BauPublicSegment[];overrides:BauPublicOverride[];createdAt:string;updatedAt:string;
}
export interface BauPreviewRow {
 originalRecurrenceId:string;nominalDate:string;startDate:string;dueDate:string;calendarVersion:number;
 scheduleVersion:number;status:'FUTURE'|'ELIGIBLE'|'OVERDUE_UNCREATED'|'GENERATED'|'SKIPPED'|'BLOCKED';
 canConfirm:boolean;task:BauTaskTemplate|null;taskId?:string;reason?:string;
 ownerName:string|null;blockedReasons:BauBlockedReason[];sameStartCount:number;
}
export interface BauPreviewSummary {
 scope:'PAGE';ready:number;overdue:number;alreadyCreated:number;blocked:number;
 openPrior:number;openPriorScope:'VISIBLE_SCHEDULE';
}
export interface BauPreviewPage {
 checkedAt:string;sourceState:'AVAILABLE'|'BLOCKED'|'DRAFT_PREVIEW';calendarVersion:number;
 items:BauPreviewRow[];hasMore:boolean;nextCursor:string|null;
 summary:BauPreviewSummary;
}
export interface BauPreview extends BauPreviewPage {token:string;version:number;}
export interface BauDefinitionPreview extends BauPreviewPage {definition:BauScheduleDefinition;}
export interface BauFuturePreview extends BauPreviewPage {
 version:number;effectiveFrom:string;
 impacted:Array<{originalRecurrenceId:string;skipped:boolean;reason:string}>;
}

/** Shared query contract; authorization is checked again against the current store snapshot. */
export function normalizeBauListQuery(value:unknown={}):BauNormalizedListQuery {
 const input=record(value),allowed=['teamId','ownerId','workstream','status','limit','offset'];
 if(Object.keys(input).some(key=>!allowed.includes(key)))fail('VALIDATION','Unknown BAU list filter.');
 const output:BauNormalizedListQuery={limit:20,offset:0};
 for(const key of ['teamId','ownerId','workstream'] as const)if(input[key]!==undefined)output[key]=identifier(input[key]);
 if(input.status!==undefined){
  if(typeof input.status!=='string'||!['DRAFT','ACTIVE','PAUSED','ARCHIVED'].includes(input.status))fail('VALIDATION','Invalid BAU status filter.');
  output.status=input.status as BauStatus;
 }
 for(const key of ['limit','offset'] as const)if(input[key]!==undefined){
  const item=input[key];
  if(typeof item!=='number'||!Number.isSafeInteger(item)||item<(key==='limit'?1:0)||item>(key==='limit'?100:100000))fail('VALIDATION','Invalid BAU pagination.');
  output[key]=item;
 }
 return output;
}
