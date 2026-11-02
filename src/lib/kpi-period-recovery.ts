import {ApiError} from './client.ts';
import {createRecoveryJournal,type RecoveryStorage} from './recovery-journal.ts';
import {parseKpiPeriodEnvelope,kpiPeriodCycleId} from '../domain/kpi-period-envelope.ts';
import type {KpiPeriodEnvelope,KpiPeriodOutcome} from '../domain/kpi-period-view.ts';

type Result={id:string;version:number};
export interface KpiPeriodRecoveryPorts {
 storage:RecoveryStorage;key:string;owns:()=>boolean;
 lock?:<T>(key:string,work:()=>Promise<T>)=>Promise<T>;
 send:(envelope:KpiPeriodEnvelope,csrf:string)=>Promise<Result>;
 outcome:(requestId:string)=>Promise<KpiPeriodOutcome>;
}
export const kpiPeriodRecoveryKey=(workspace:string,actor:string)=>`pm-period-request:v1:${encodeURIComponent(workspace)}:${encodeURIComponent(actor)}`;

/** No automatic retries. An explicit retry queries the receipt before reusing the exact POST. */
export function createKpiPeriodRecovery(ports:KpiPeriodRecoveryPorts) {
 const journal=createRecoveryJournal(ports.storage,ports.key,parseKpiPeriodEnvelope);
 const owns=()=>{if(!ports.owns())throw Error('The session or workspace scope changed. Return as the original owner to recover this request.');};
 const locked=<T>(work:()=>Promise<T>):Promise<T>=>{
  if(!ports.lock)return Promise.reject(Error('Web Locks are required before writing or recovering a request.'));
  return ports.lock(ports.key,async()=>{owns();return work();});
 };
 const verified=(value:unknown,envelope:KpiPeriodEnvelope):Result=>{
  const result=value as Partial<Result>|null;
  if(!result||result.id!==kpiPeriodCycleId(envelope)||!Number.isSafeInteger(result.version)||Number(result.version)<1){
   throw new ApiError(0,'INVALID_RESPONSE','The original write result is not confirmed. Keep its request ID.','unknown');
  }
  return {id:result.id,version:result.version as number};
 };
 const send=async(envelope:KpiPeriodEnvelope,csrf:string,recovering:boolean):Promise<Result>=>{
  owns();
  let response:Result;
  try{response=await ports.send(structuredClone(envelope),csrf);}
  catch(error){
   // A later denial cannot prove that an earlier uncertain attempt did not commit.
   const definite=error instanceof ApiError&&error.code!=='INVALID_RESPONSE'&&error.outcome!=='unknown'&&
    (error.outcome==='not_committed'||error.status>=400&&error.status<500);
   if(!recovering&&definite&&ports.owns())journal.clear(envelope.requestId,'first-rejected');
   throw error;
  }
  owns();const result=verified(response,envelope);journal.clear(envelope.requestId);return result;
 };
 const checkPending=async(envelope:KpiPeriodEnvelope):Promise<KpiPeriodOutcome>=>{
  owns();const outcome=await ports.outcome(envelope.requestId);owns();
  if(outcome?.status==='completed'){
   const result=verified(outcome.result,envelope);journal.clear(envelope.requestId);return {status:'completed',result};
  }
  if(outcome?.status!=='unfinished')throw new ApiError(0,'INVALID_RESPONSE','The original request outcome is unavailable.','unknown');
  return {status:'unfinished'};
 };
 return {
  pending:()=>{owns();return journal.read();},
  write:(input:KpiPeriodEnvelope,csrf:string)=>locked(async()=>{
   const envelope=parseKpiPeriodEnvelope(input);
   if(journal.read())throw Error('Resolve the previous pending request with Check result or explicit retry before another write.');
   journal.persist(envelope);owns();return send(envelope,csrf,false);
  }),
  check:()=>locked(async():Promise<KpiPeriodOutcome>=>{
   const envelope=journal.read();return envelope?checkPending(envelope):{status:'unfinished'};
  }),
  retry:(csrf:string)=>locked(async()=>{
   const envelope=journal.read();if(!envelope)throw Error('No pending request to retry.');
   const outcome=await checkPending(envelope);
   if(outcome.status==='completed')return outcome.result;
   journal.persist(envelope);owns();return send(envelope,csrf,true);
  }),
 };
}
