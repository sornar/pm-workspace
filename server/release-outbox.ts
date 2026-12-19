import {isDeepStrictEqual} from 'node:util';
import {randomUUID} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,lstatSync} from 'node:fs';
import {join} from 'node:path';

import {materializeCurrent} from '../src/domain/current-state.ts';
import {reconcileRelease,type TrustedReleaseEvent} from '../src/domain/release-center.ts';
import {issueList,semanticVersion} from '../src/domain/release-validation.ts';
import {fail,identifier} from '../src/domain/validation.ts';
import type {State} from '../src/domain/model.ts';
import type {Repository} from './store.ts';
import {readPermit,need,sha256,utc,verdict,type Journal,type Immutable,type Authority,type Provider} from './production-host.ts';
import {releaseSelection,verifyReleaseActor,type CenterScope} from './release-issue-gate.ts';
import {sameDeployment,type WindowRecord} from './production-window.ts';

// Imported only by the offline, pinned release operator. No browser command accepts these fields.
export interface DeliveryProof {
 previous?:{signed:unknown;proof:DeliveryProof};
 journal:Journal;window:WindowRecord;report:Record<string,unknown>;exitCode:number;
 observation:{from:string;through:string;served:Immutable;health:number;ready:number;anonymous:number;writerEpoch:number};
}

const authorized=Symbol('verified terminal release');
function verifyObservation(input:unknown,provider:Provider,authorities:readonly Authority[],proof:DeliveryProof,now:number,historical=false){
 const {plan}=readPermit(input,provider,authorities,now,historical);
 const {journal,window,observation}=proof;
 const primary=plan.operation==='promote';
 const center=(plan as typeof plan&{releaseCenter?:CenterScope}).releaseCenter;
 need((primary||plan.operation==='rollback')&&center&&plan.staged&&center.proofSha256===sha256(JSON.stringify(proof)),'RELEASE_DELIVERY_SCOPE');
 const recovery=center.recovery?.sha256;
 need(recovery===journal.recoverySha256&&recovery===window.recoverySha256&&
  (recovery===undefined?!proof.previous&&(primary||window.initial.candidate!==plan.pair.primary):
    !primary&&/^[a-f0-9]{64}$/.test(recovery)&&!!proof.previous),'RELEASE_RECOVERY_HISTORY');
 need(!(primary||recovery)||journal.releaseCenterSha256===releaseSelection(plan,center.version).digest,'RELEASE_DELIVERY_SELECTION');
 // A renewed delivery may attest to the same signed observation. It cannot
 // move the observation interval or confer a live lease on an old writer.
 const {observationPermit,...selection}=center;
 let observedLease=plan.lease;
 if(observationPermit!==undefined){
  const {plan:original}=readPermit(observationPermit,provider,authorities,now,true);
  need(original.operation===plan.operation&&original.releaseId===plan.releaseId&&
    isDeepStrictEqual(original.pair,plan.pair)&&isDeepStrictEqual(original.staged,plan.staged)&&
    isDeepStrictEqual(original.predecessor,plan.predecessor)&&
    isDeepStrictEqual((original as typeof plan&{releaseCenter?:CenterScope}).releaseCenter,selection)&&
    Date.parse(original.lease.startsAt)<=Date.parse(plan.lease.startsAt),'RELEASE_OBSERVATION_SCOPE');
  observedLease=original.lease;
 }
 need((!historical||primary&&!proof.previous)&&Date.parse(observation.from)>=Date.parse(observedLease.startsAt)&&
  Date.parse(observation.through)<Date.parse(observedLease.expiresAt),'RELEASE_DELIVERY_HISTORY');
 const target=primary?plan.staged.primary:plan.staged.fallback;
 for(const record of [window,journal]){
  need(record.releaseId===plan.releaseId&&record.project===provider.project&&record.pair.primary===plan.pair.primary&&
   record.pair.fallback===plan.pair.fallback,'RELEASE_DELIVERY_PAIR');
 }
 need(sameDeployment(journal.predecessor,plan.predecessor)&&journal.status===(primary?'PRODUCTION_VERIFIED':'ROLLBACK_VERIFIED')&&journal.operation===plan.operation&&
  journal.deployment===target.deployment&&window.status==='RESTORED'&&window.action==='restore'&&
  sameDeployment(window.target,target)&&sameDeployment(observation.served,target),'RELEASE_DELIVERY_ROUTE');
 need(proof.exitCode===0&&verdict(proof.report,plan.pair.primary,primary?'enforce':'preflight'),'RELEASE_DELIVERY_GATES');
 need(utc(window.observedAt)&&utc(observation.from)&&utc(observation.through)&&
  Date.parse(window.observedAt!)<=Date.parse(observation.from)&&Date.parse(observation.through)<=now&&
  Date.parse(observation.through)-Date.parse(observation.from)>=600000&&
  observation.health===200&&observation.ready===200&&observation.anonymous===401&&
  Number.isSafeInteger(journal.databaseEpoch)&&journal.databaseEpoch!>=0&&observation.writerEpoch===journal.databaseEpoch!+1&&
  Number.isSafeInteger(observation.writerEpoch)&&observation.writerEpoch>0,'RELEASE_DELIVERY_OBSERVATION');
 const event:TrustedReleaseEvent={
  eventId:plan.releaseId+'-'+plan.operation,kind:primary?'PRODUCTION_VERIFIED':'ROLLED_BACK',
  version:semanticVersion(center.version),commit:plan.pair.primary,issueIds:issueList(center.issueIds).sort(),occurredAt:observation.through
 };
 return {event,actorId:identifier(center.actorId),project:provider.project,
  pair:plan.pair,releaseId:plan.releaseId,staged:plan.staged,target,proofSha256:center.proofSha256,expiresAt:Date.parse(plan.lease.expiresAt)};
}

function storeOnce(file:string,bytes:string){
 if(!existsSync(file))writeFileSync(file,bytes,{flag:'wx',mode:0o600,flush:true});
 need(lstatSync(file).isFile()&&readFileSync(file,'utf8')===bytes,'RELEASE_DELIVERY_CONFLICT');
}





// A historical permit can attest only to the prior promotion. The fresh rollback
// signature covers both proofs, and only its current writer and lease may be used.
export function verifyHistoricalPromotion(previous:NonNullable<DeliveryProof['previous']>,provider:Provider,authorities:readonly Authority[],now:number){
 return verifyObservation(previous.signed,provider,authorities,previous.proof,now,true);
}
export function verifiedDelivery(input:unknown,provider:Provider,authorities:readonly Authority[],proof:DeliveryProof,now=Date.now()){
 const current=verifyObservation(input,provider,authorities,proof,now);
 const source=proof.previous;
 let previous:ReturnType<typeof verifyObservation>|undefined;
 if(source){
  previous=verifyHistoricalPromotion(source,provider,authorities,now);
  need(current.event.kind==='ROLLED_BACK'&&previous.releaseId!==current.releaseId&&previous.actorId===current.actorId&&
   previous.event.version===current.event.version&&previous.pair.primary===current.pair.primary&&
   previous.pair.fallback===current.pair.fallback&&sameDeployment(previous.staged.primary,proof.window.initial)&&
   sameDeployment(previous.staged.primary,proof.journal.predecessor)&&
   previous.staged.primary.deployment!==current.staged.primary.deployment&&
   previous.staged.fallback.deployment!==current.staged.fallback.deployment&&
   Date.parse(previous.event.occurredAt)<Date.parse(proof.journal.requestedAt)&&
   source.proof.observation.writerEpoch<proof.observation.writerEpoch&&
   current.event.issueIds.every(id=>previous!.event.issueIds.includes(id)),'RELEASE_DELIVERY_HISTORY');
 }
 // One window can restore only once. A fallback inside that same window
 // never published fixes. No historical primary receipt may be inferred.
 const unpublished=current.event.kind==='ROLLED_BACK'&&!source&&proof.window.initial.candidate!==current.pair.primary;
 need(!unpublished||current.event.issueIds.length===0,'RELEASE_ROLLBACK_NO_PUBLISHED_FIXES');
 return {[authorized]:true,...current,previous,unpublished};
}

function stageEvent(directory:string,{actorId,event,project,proofSha256,target}:ReturnType<typeof verifyObservation>){
 const bytes=JSON.stringify({actorId,event,project,proofSha256,target});
 const digest=sha256(bytes),key='release_'+sha256(project+'|'+event.eventId).slice(0,48);
 const base=join(directory,key);
 storeOnce(base+'.pending.json',bytes);
 return {digest,key,finish:()=>storeOnce(base+'.delivered.json',JSON.stringify({digest}))};
}

// Event identity never changes. Only a proven rejection permits a new attempt.
// A held or unknown admission is quarantined under its original request key.
export async function deliverRelease(repo:Repository,directory:string,delivery:ReturnType<typeof verifiedDelivery>,clock=Date.now){
 const {actorId,event,project,expiresAt,previous}=delivery;
 const active=()=>{
  need(delivery[authorized],'RELEASE_DELIVERY_AUTHORITY');
  if(clock()>=expiresAt)fail('CONFLICT','RELEASE_DELIVERY_EXPIRED',409);
 };
 active();
 need(lstatSync(directory).isDirectory(),'RELEASE_DELIVERY_DIRECTORY');
 const prior=previous&&stageEvent(directory,previous);
 const pending=stageEvent(directory,delivery);
 const {digest,key}=pending;
 const control=repo.cutover;
 need(control,'RELEASE_DELIVERY_FENCE');
 const finish=(result:'APPLIED'|'REPLAY')=>{prior?.finish();pending.finish();return result;};
 const principalHash=sha256(JSON.stringify([project,actorId,event.eventId,digest]));
 for(let attempt=0;attempt<32;attempt++){
  const requestId=key+'_'+attempt;
  const intent={lane:'workspace' as const,actorId,requestId,digest};
  const check=async(state:State)=>{
   verifyReleaseActor(state,actorId);
   const audit=state.activity.find(a=>a.actorId===actorId&&a.requestId===requestId);
   const receipt=await repo.receipt(actorId,requestId);
   if(audit)need(audit.requestHash===digest,'RELEASE_DELIVERY_CONFLICT');
   if(receipt)need(receipt.requestHash===digest,'RELEASE_DELIVERY_CONFLICT');
   return Boolean(audit||receipt);
  };
  const inspect=()=>repo.transact(async state=>({state,result:await check(state)}));
  if(await inspect())return finish('REPLAY');
  active();
  const admission=await control.reserve(intent,{principalHash});
  if(admission==='committed'&&await inspect())return finish('REPLAY');
  if(admission==='held'&&(await control.recoverRejected?.('workspace',actorId,requestId,principalHash,digest))?.status==='rejected')continue;
  need(admission==='reserved','RELEASE_DELIVERY_HELD');
  const applied=await repo.transact(async state=>{
   active();
   if(await check(state))return {state,result:false};
   const draft=materializeCurrent(state);
   if(previous)reconcileRelease(draft,previous.event);
   // Record the observed release even if a new Critical incident arrived after routing.
   if(!reconcileRelease(draft,event,delivery.unpublished).applied)fail('CONFLICT','RELEASE_DELIVERY_UNRECONCILED',409);
   draft.activity.push({id:'evt_'+randomUUID(),actorId,action:'PRIVATE_UPDATE',entityId:actorId,detail:'',
    createdAt:new Date(clock()).toISOString(),requestId,requestHash:digest,result:{id:actorId,version:1},changes:{}});
   active();
   return {state:draft,result:true};
  },intent);
  return finish(applied?'APPLIED':'REPLAY');
 }
 throw Error('RELEASE_DELIVERY_RECOVERY_LIMIT');
}
