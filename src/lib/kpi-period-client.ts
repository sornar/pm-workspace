import {api,ApiError} from './client.ts';
import type {KpiPeriodQuery,KpiPeriodList,KpiPeriodDetail,KpiPeriodHistory,KpiPeriodEnvelope,KpiPeriodOutcome,KpiPeriodBoundOutcome} from '../domain/kpi-period-view.ts';
import type {KpiBackfillRequest,KpiBackfillPreview} from '../domain/kpi-period-backfill.ts';

import type {KpiPeriodEditorContext,KpiPeriodCatalogQuery,KpiPeriodCatalogPage} from '../domain/kpi-period-edit-view.ts';

const root='/api/kpi-periods';
/** Verify Team-read access without submitting or requiring an incomplete draft. */
export async function getKpiBackfillAccess(teamId:string,signal?:AbortSignal):Promise<{teamId:string;sourceState:'ready'}>{
 const result=await api<unknown>(root+'/backfill/access?'+new URLSearchParams({teamId}),{signal});
 if(!result||typeof result!=='object'||Array.isArray(result)||Object.keys(result).sort().join(',')!=='sourceState,teamId'||
  (result as {teamId?:unknown}).teamId!==teamId||(result as {sourceState?:unknown}).sourceState!=='ready')
  throw new ApiError(200,'INVALID_RESPONSE','Unable to verify KPI backfill access.');
 return {teamId,sourceState:'ready'};
}
/** Read-only server-side preview; POST carries private certified sources but never mutates or auto-confirms. */
export function getKpiBackfillPreview(request:KpiBackfillRequest,csrf:string,signal?:AbortSignal):Promise<KpiBackfillPreview>{
 return api<KpiBackfillPreview>(root+'/backfill/preview',{method:'POST',headers:{'X-CSRF-Token':csrf},body:JSON.stringify(request),signal});
}
export function getKpiPeriodEditor(cycleId:string,signal?:AbortSignal):Promise<KpiPeriodEditorContext> {
 return api<KpiPeriodEditorContext>(root+'/'+encodeURIComponent(cycleId)+'/editor',{signal});
}
export function getKpiPeriodCatalog(query:KpiPeriodCatalogQuery,signal?:AbortSignal):Promise<KpiPeriodCatalogPage> {
 const params=new URLSearchParams({teamId:query.teamId});
 for(const key of ['limit','offset'] as const){const value=query[key];if(value!==undefined)params.set(key,String(value));}
 return api<KpiPeriodCatalogPage>(root+'/catalog?'+params.toString(),{signal});
}
export function getKpiPeriods(query:KpiPeriodQuery={},signal?:AbortSignal):Promise<KpiPeriodList> {
 const params=new URLSearchParams();
 for(const key of ['teamId','month','limit','offset'] as const){const value=query[key];if(value!==undefined)params.set(key,String(value));}
 return api<KpiPeriodList>(root+(params.size?'?'+params.toString():''),{signal});
}
export function getKpiPeriod(cycleId:string,signal?:AbortSignal):Promise<KpiPeriodDetail> {
 return api<KpiPeriodDetail>(root+'/'+encodeURIComponent(cycleId),{signal});
}
export function getKpiPeriodHistory(cycleId:string,signal?:AbortSignal):Promise<KpiPeriodHistory> {
 return api<KpiPeriodHistory>(root+'/'+encodeURIComponent(cycleId)+'/history',{signal});
}
export function getKpiPeriodOutcome(requestId:string,signal?:AbortSignal):Promise<KpiPeriodOutcome> {
 return api<KpiPeriodOutcome>(root+'/outcome/'+encodeURIComponent(requestId),{signal});
}
export function getKpiPeriodBoundOutcome(envelope:KpiPeriodEnvelope,csrf:string,signal?:AbortSignal):Promise<KpiPeriodBoundOutcome> {
 return api<KpiPeriodBoundOutcome>(root+'/outcome/check',{method:'POST',headers:{'X-CSRF-Token':csrf},body:JSON.stringify(envelope),signal});
}
/** The caller owns the stable envelope. Never retry a POST or invent a replacement request ID here. */
export async function sendKpiPeriodCommand(envelope:KpiPeriodEnvelope,csrf:string):Promise<{id:string;version:number}> {
 try{return await api<{id:string;version:number}>(root+'/commands',{
  method:'POST',headers:{'X-CSRF-Token':csrf},body:JSON.stringify(envelope),
 });}catch(error){
  if(error instanceof ApiError&&error.status>=400&&error.status<500&&error.code!=='INVALID_RESPONSE')throw error;
  throw new ApiError(error instanceof ApiError?error.status:0,
   error instanceof ApiError?error.code:'WRITE_OUTCOME_UNKNOWN',
   'The write result is not confirmed. Check the result using the same request ID before retrying.','unknown');
 }
}
