import {ApiError,isKnownCutoverRejection} from './client.ts';
import {createRecoveryJournal,type RecoveryStorage} from './recovery-journal.ts';
import {parseBauEnvelope,verifyBauWriteResult,type BauEnvelope,type BauWriteResult,type BauOutcome} from '../domain/bau-envelope.ts';

export interface BauRecoveryPorts {
 storage:RecoveryStorage;key:string;owns:()=>boolean;
 lock?:<T>(key:string,work:()=>Promise<T>)=>Promise<T>;
 send:(envelope:BauEnvelope,csrf:string)=>Promise<unknown>;
 outcome:(requestId:string)=>Promise<BauOutcome>;
}
export const bauRecoveryKey=(workspace:string,actor:string)=>`pm-bau-request:v1:${encodeURIComponent(workspace)}:${encodeURIComponent(actor)}`;

/** The shared journal owns persistence. BAU supplies strict envelopes and occurrence-aware result verification. */
export function createBauRecovery(ports:BauRecoveryPorts){
 const journal=createRecoveryJournal(ports.storage,ports.key,parseBauEnvelope);
 const owns=()=>{if(!ports.owns())throw Error('The session or workspace scope changed. Return as the original owner to recover this request.');};
 const samePending=(envelope:BauEnvelope)=>ports.owns()&&JSON.stringify(journal.read())===JSON.stringify(envelope);
 const requirePending=(envelope:BauEnvelope)=>{
  if(!samePending(envelope))throw Error('The pending BAU request or its owner changed while checking the outcome.');
 };
 const locked=<T>(work:()=>Promise<T>):Promise<T>=>{
  if(!ports.lock)return Promise.reject(Error('Web Locks are required before writing or recovering a request.'));
  return ports.lock(ports.key,async()=>{owns();return work();});
 };
 const verified=(value:unknown,envelope:BauEnvelope):BauWriteResult=>{
  try{return verifyBauWriteResult(value,envelope);}
  catch{throw new ApiError(0,'INVALID_RESPONSE','The original BAU write is not confirmed. Keep its request ID.','unknown');}
 };
 const send=async(envelope:BauEnvelope,csrf:string,recovering:boolean):Promise<BauWriteResult>=>{
  requirePending(envelope);let response:unknown;
  try{response=await ports.send(structuredClone(envelope),csrf);}
  catch(error){
   const definite=error instanceof ApiError&&error.code!=='INVALID_RESPONSE'&&error.outcome!=='unknown'&&
    (error.outcome==='not_committed'||error.status>=400&&error.status<500);
   if((isKnownCutoverRejection(error)||!recovering&&definite)&&samePending(envelope))journal.clear(envelope.requestId);
   throw error;
  }
  requirePending(envelope);const result=verified(response,envelope);journal.clear(envelope.requestId);return result;
 };
 const checkPending=async(envelope:BauEnvelope,csrf?:string):Promise<BauOutcome>=>{
  requirePending(envelope);let outcome:BauOutcome;
  try{outcome=await ports.outcome(envelope.requestId);}
  catch(error){
   if(!isKnownCutoverRejection(error)||!samePending(envelope))throw error;
   // The GET identifies a request ID. The POST verifies the original command digest.
   if(!csrf)throw new ApiError(503,'WRITE_OUTCOME_UNKNOWN','Use explicit retry to confirm the outcome of the original BAU request.','unknown');
   return {status:'completed',result:await send(envelope,csrf,true)};
  }
  requirePending(envelope);
  if(outcome?.status==='completed'){
   const result=verified(outcome.result,envelope);journal.clear(envelope.requestId);return {status:'completed',result};
  }
  if(outcome?.status!=='unfinished')throw new ApiError(0,'INVALID_RESPONSE','The original BAU request result is unavailable.','unknown');
  return {status:'unfinished'};
 };
 return {
  pending:()=>{owns();return journal.read();},
  write:(input:BauEnvelope,csrf:string)=>locked(async()=>{
   const envelope=parseBauEnvelope(input);
   if(journal.read())throw Error('Resolve the previous pending BAU request with Check result or explicit retry before another write.');
   journal.persist(envelope);owns();return send(envelope,csrf,false);
  }),
  check:()=>locked(async():Promise<BauOutcome>=>{
   const envelope=journal.read();return envelope?checkPending(envelope):{status:'unfinished'};
  }),
  retry:(csrf:string)=>locked(async()=>{
   const envelope=journal.read();if(!envelope)throw Error('No pending BAU request to retry.');
   const outcome=await checkPending(envelope,csrf);
   return outcome.status==='completed'?outcome.result:send(envelope,csrf,true);
  }),
 };
}
