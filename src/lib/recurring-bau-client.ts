import {api,ApiError} from './client.ts';
import {parseBauEnvelope,type BauEnvelope,type BauOutcome,type BauWriteResult,type BauBoundOutcome} from '../domain/bau-envelope.ts';
import type {BauListQuery,BauScheduleList,BauScheduleDetail,BauEditorContext,BauPreview,BauPageOptions,BauDefinitionPreview,BauFuturePreview} from '../domain/bau-view.ts';
import type {BauScheduleDefinition,BauFutureChanges} from '../domain/bau-model.ts';
export type {BauEnvelope,BauOutcome,BauWriteResult} from '../domain/bau-envelope.ts';
export type {BauScheduleList,BauPreview,BauPreviewRow} from '../domain/bau-view.ts';
export interface BauHistoryView {checkedAt:string;items:BauScheduleDetail[];total:number;limit:number;offset:number;}
const root='/api/recurring-bau',segment=encodeURIComponent;
const query=(input:object)=>{
 const values=Object.entries(input).filter(([,value])=>value!==undefined&&value!=='').map(([key,value])=>[key,String(value)]);
 const search=new URLSearchParams(values).toString();return search?'?'+search:'';
};
export function getRecurringBau(filters:BauListQuery={},signal?:AbortSignal):Promise<BauScheduleList>{
 return api(root+query(filters),{signal});
}
export function getRecurringBauEditor(teamId:string,signal?:AbortSignal):Promise<BauEditorContext>{
 return api(root+'/context'+query({teamId}),{signal});
}
export function getRecurringBauDetail(id:string,signal?:AbortSignal):Promise<BauScheduleDetail>{
 return api(root+'/'+segment(id),{signal});
}
export function getRecurringBauHistory(id:string,page:{limit?:number;offset?:number}={},signal?:AbortSignal):Promise<BauHistoryView>{
 return api(root+'/'+segment(id)+'/history'+query(page),{signal});
}
export function getRecurringBauPreview(id:string,start:string,endExclusive:string,signal?:AbortSignal,page:BauPageOptions={}):Promise<BauPreview>{
 return api(root+'/'+segment(id)+'/preview'+query({start,endExclusive,...page}),{signal});
}
export function previewRecurringBauDefinition(definition:BauScheduleDefinition,window:{start:string;endExclusive:string},csrf:string,signal?:AbortSignal,page?:BauPageOptions):Promise<BauDefinitionPreview>{
 return api(root+'/definition-preview',{method:'POST',headers:{'X-CSRF-Token':csrf},signal,
  body:JSON.stringify({definition,window,...(page?{page}:{})})});
}
export function previewRecurringBauFuture(id:string,version:number,effectiveFrom:string,changes:BauFutureChanges,
 window:{start:string;endExclusive:string},csrf:string,signal?:AbortSignal,page?:BauPageOptions):Promise<BauFuturePreview>{
 return api(root+'/'+segment(id)+'/future-preview',{method:'POST',headers:{'X-CSRF-Token':csrf},signal,
  body:JSON.stringify({version,effectiveFrom,changes,window,...(page?{page}:{})})});
}
/** A missing receipt is unresolved, not proof that a previous write did not commit. */
export async function getRecurringBauOutcome(requestId:string,signal?:AbortSignal):Promise<BauOutcome>{
 let value:unknown;
 try{value=await api(root+'/outcome/'+segment(requestId),{signal});}
 catch(error){if(error instanceof ApiError&&error.status===404&&error.code==='NOT_FOUND')return {status:'unfinished'};throw error;}
 const receipt=value as {action?:unknown;scheduleId?:unknown;result?:unknown}|null;
 if(!receipt||typeof receipt!=='object'||Array.isArray(receipt)||typeof receipt.action!=='string'||typeof receipt.scheduleId!=='string'||!receipt.scheduleId||!Object.hasOwn(receipt,'result')||receipt.result===null||receipt.result===undefined)
  throw new ApiError(0,'INVALID_RESPONSE','The original BAU request result cannot be verified. Keep its request ID.','unknown');
 // Exact schedule/version or occurrence identities are verified against the saved envelope by recovery.
 return {status:'completed',result:receipt.result as BauWriteResult};
}
export function getRecurringBauBoundOutcome(envelope:BauEnvelope,csrf:string,signal?:AbortSignal):Promise<BauBoundOutcome>{
 return api(root+'/outcome/check',{method:'POST',headers:{'X-CSRF-Token':csrf},body:JSON.stringify(envelope),signal});
}
/** Validate intent before dispatch. Never generate an ID or retry a write in this transport. */
export async function sendRecurringBauCommand(input:BauEnvelope,csrf:string):Promise<unknown>{
 const envelope=parseBauEnvelope(input);
 try{return await api(root+'/commands',{method:'POST',headers:{'X-CSRF-Token':csrf},body:JSON.stringify(envelope)});}
 catch(error){
  if(error instanceof ApiError&&error.status>=400&&error.status<500&&error.code!=='INVALID_RESPONSE')throw error;
  throw new ApiError(error instanceof ApiError?error.status:0,error instanceof ApiError?error.code:'WRITE_OUTCOME_UNKNOWN',
   'BAU write outcome is unknown. Recover the same request ID before retrying.','unknown');
 }
}
