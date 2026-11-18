import {ApiError} from './client.ts';
import {createBoundJournal,type RecoveryStorage} from './bound-recovery-journal.ts';
import {createBoundRecovery} from './bound-recovery-controller.ts';
import {verifyBoundReceipt} from './bound-receipt-check.ts';
import {envelopeDigest} from './bound-envelope-digest.ts';
import {parseBauEnvelope,verifyBauWriteResult,type BauEnvelope,type BauWriteResult,type BauBoundOutcome} from '../domain/bau-envelope.ts';

type Owner={workspaceId:string;actorId:string};
export interface BauRecoveryPorts {
 storage:RecoveryStorage;key:string;owner:Owner;owns:()=>boolean;
 lock?:<T>(key:string,work:()=>Promise<T>)=>Promise<T>;
 send:(envelope:BauEnvelope,csrf:string)=>Promise<unknown>;
 outcome:(envelope:BauEnvelope)=>Promise<BauBoundOutcome>;
}
export const bauRecoveryKey=(workspace:string,actor:string)=>`pm-bau-request:v1:${encodeURIComponent(workspace)}:${encodeURIComponent(actor)}`;

/** A BAU receipt binds the entire original envelope, including any preview token. */
export function createBauRecovery(ports:BauRecoveryPorts){
 const {owner}=ports;
 if(!owner||!owner.workspaceId?.trim()||!owner.actorId?.trim()||ports.key!==bauRecoveryKey(owner.workspaceId,owner.actorId))
  throw Error('The BAU recovery owner does not match its journal.');
 const journal=createBoundJournal(ports.storage,ports.key,parseBauEnvelope);
 const verifyRejection=(code:unknown,status:unknown):{code:string;status:number}|null=>
  code==='VALIDATION'&&status===400?{code,status}:code==='CONFLICT'&&status===409?{code,status}:null;
 return createBoundRecovery<BauEnvelope,BauWriteResult>({
  key:ports.key,owns:ports.owns,lock:ports.lock,journal,parse:parseBauEnvelope,send:ports.send,outcome:ports.outcome,
  digest:envelope=>envelopeDigest('bau',parseBauEnvelope(envelope)),
  verify:(receipt,envelope)=>verifyBoundReceipt({owner,envelope:parseBauEnvelope(envelope),service:'bau',receipt,
   digest:(_service,value)=>envelopeDigest('bau',value),verifyResult:verifyBauWriteResult,verifyRejection}),
  isUnfinished:(value,envelope)=>{
   if(!value||typeof value!=='object'||Array.isArray(value))return false;
   const row=value as Record<string,unknown>;
   return Object.keys(row).sort().join(',')==='actorId,requestId,status,workspaceId'&&row.status==='unfinished'&&
    row.actorId===owner.actorId&&row.workspaceId===owner.workspaceId&&row.requestId===envelope.requestId;
  },
  rejectedError:error=>new ApiError(error.status,error.code,
   error.code==='CONFLICT'?'The BAU schedule changed. Refresh authorized data before another request.':
    'The original BAU request was rejected. Review the saved draft before another request.','rejected'),
  unknownError:()=>new ApiError(0,'WRITE_OUTCOME_UNKNOWN','The original BAU request is not confirmed. Keep its request ID.','unknown'),
 });
}
