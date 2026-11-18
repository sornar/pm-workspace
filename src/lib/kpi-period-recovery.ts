import {ApiError} from './client.ts';
import {createBoundJournal,type RecoveryStorage} from './bound-recovery-journal.ts';
import {createBoundRecovery} from './bound-recovery-controller.ts';
import {verifyBoundReceipt} from './bound-receipt-check.ts';
import {envelopeDigest} from './bound-envelope-digest.ts';
import {parseKpiPeriodEnvelope,kpiPeriodCycleId} from '../domain/kpi-period-envelope.ts';
import type {KpiPeriodEnvelope,KpiPeriodBoundOutcome} from '../domain/kpi-period-view.ts';

type Result={id:string;version:number};
type Owner={workspaceId:string;actorId:string};
export interface KpiPeriodRecoveryPorts {
 storage:RecoveryStorage;key:string;owner:Owner;owns:()=>boolean;
 lock?:<T>(key:string,work:()=>Promise<T>)=>Promise<T>;
 send:(envelope:KpiPeriodEnvelope,csrf:string)=>Promise<Result>;
 outcome:(envelope:KpiPeriodEnvelope)=>Promise<KpiPeriodBoundOutcome>;
}
export const kpiPeriodRecoveryKey=(workspace:string,actor:string)=>`pm-period-request:v1:${encodeURIComponent(workspace)}:${encodeURIComponent(actor)}`;

/** Every terminal result is rechecked against the authenticated owner and exact command. */
export function createKpiPeriodRecovery(ports:KpiPeriodRecoveryPorts) {
 const {owner}=ports;
 if(!owner||!owner.workspaceId?.trim()||!owner.actorId?.trim()||ports.key!==kpiPeriodRecoveryKey(owner.workspaceId,owner.actorId))
  throw Error('The KPI recovery owner does not match its journal.');
 const journal=createBoundJournal(ports.storage,ports.key,parseKpiPeriodEnvelope);
 const verifyResult=(value:unknown,envelope:KpiPeriodEnvelope):Result=>{
  const row=value as Partial<Result>|null;
  const expected=envelope.command.type==='CREATE_KPI_CYCLE'?1:envelope.command.version+1;
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).sort().join(',')!=='id,version'||
   row.id!==kpiPeriodCycleId(envelope)||!Number.isSafeInteger(expected)||row.version!==expected)
   throw Error('The original KPI result does not match the command.');
  return {id:row.id,version:row.version};
 };
 const verifyRejection=(code:unknown,status:unknown):{code:string;status:number}|null=>
  code==='VALIDATION'&&status===400?{code,status}:code==='CONFLICT'&&status===409?{code,status}:
   code==='INVALID_STATE'&&status===409?{code,status}:null;
 return createBoundRecovery<KpiPeriodEnvelope,Result>({
  key:ports.key,owns:ports.owns,lock:ports.lock,journal,parse:parseKpiPeriodEnvelope,send:ports.send,outcome:ports.outcome,
  digest:envelope=>envelopeDigest('period',parseKpiPeriodEnvelope(envelope)),
  verify:(receipt,envelope)=>verifyBoundReceipt({owner,envelope:parseKpiPeriodEnvelope(envelope),service:'period',receipt,
   digest:(_service,value)=>envelopeDigest('period',value),verifyResult,verifyRejection}),
  isUnfinished:(value,envelope)=>{
   if(!value||typeof value!=='object'||Array.isArray(value))return false;
   const row=value as Record<string,unknown>;
   return Object.keys(row).sort().join(',')==='actorId,requestId,status,workspaceId'&&row.status==='unfinished'&&
    row.actorId===owner.actorId&&row.workspaceId===owner.workspaceId&&row.requestId===envelope.requestId;
  },
  rejectedError:error=>new ApiError(error.status,error.code,
   error.code==='CONFLICT'?'The KPI period changed. Refresh authorized data before another request.':
    'The original KPI period request was rejected. Review the saved draft before another request.','rejected'),
  unknownError:()=>new ApiError(0,'WRITE_OUTCOME_UNKNOWN','The original KPI request is not confirmed. Keep its request ID.','unknown'),
 });
}
