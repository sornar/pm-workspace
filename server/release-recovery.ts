import {isDeepStrictEqual} from 'node:util';
import {semanticVersion} from '../src/domain/release-validation.ts';
import {need,utc,readAuthorizedPayload,sha256,type Authority,type Journal,type Permit,type Provider} from './production-host.ts';
import {sameDeployment,type WindowRecord} from './production-window.ts';
import {verifyHistoricalPromotion,type DeliveryProof} from './release-outbox.ts';
import {releaseSelection,type CenterScope} from './release-issue-gate.ts';

type RecoveryPlan=Pick<Permit,'releaseId'|'lease'|'pair'|'provider'|'predecessor'>&{operation:string;releaseCenter?:CenterScope};
type Approval={schema:string;operation:string;releaseId:string;lease:Permit['lease'];pair:Permit['pair'];provider:Provider;
 previousSha256:string;fallbackVersion:string;actorId:string};
export type RecoveryPacket={authorization:unknown;previous:NonNullable<DeliveryProof['previous']>};

export type TerminalRecovery={window:WindowRecord;journal:Journal;stages:(Journal|undefined)[]};

// Only factual delivery after restoration can reference a completed preparation.
// The route, both Stage records and the window must all prove the original lease.
function completedUnderLease(plan:RecoveryPlan,lease:Permit['lease'],record:TerminalRecovery,now:number){
 const {window,journal,stages}=record;
 const start=Date.parse(lease.startsAt),end=Date.parse(lease.expiresAt);
 const within=(time?:string)=>utc(time)&&start<=Date.parse(time!)&&Date.parse(time!)<end&&Date.parse(time!)<=now;
 const marked=plan.releaseCenter?.recovery?.sha256;
 return plan.operation==='rollback'&&!!marked&&utc(lease.startsAt)&&utc(lease.expiresAt)&&
  window.status==='RESTORED'&&window.action==='restore'&&window.leaseReference===lease.reference&&
  window.recoverySha256===marked&&window.releaseId===plan.releaseId&&within(window.requestedAt)&&within(window.observedAt)&&
  Date.parse(window.requestedAt)<=Date.parse(window.observedAt!)&&
  journal.operation==='rollback'&&journal.status==='ROLLBACK_VERIFIED'&&within(journal.verifiedAt)&&
  Date.parse(journal.verifiedAt!)<=Date.parse(window.requestedAt)&&stages.length===2&&
  stages[0]?.operation==='stage-primary'&&stages[1]?.operation==='stage-fallback'&&
  stages.every(s=>s?.status==='STAGED_AND_BOUND'&&within(s.verifiedAt)&&Date.parse(s.verifiedAt!)<=Date.parse(journal.requestedAt))&&
  [journal,...stages].every(s=>s?.releaseId===plan.releaseId&&s.project===plan.provider.project&&
   isDeepStrictEqual(s.pair,plan.pair)&&s.leaseReference===lease.reference&&s.leaseExpiresAt===lease.expiresAt&&
   s.recoverySha256===marked&&within(s.requestedAt)&&Date.parse(s.requestedAt)<=Date.parse(s.verifiedAt!));
}

// Recovery is a different, independently signed round. The original verified
// promotion and restored assignment window must still exist on this host.
export function verifyRecovery(plan:RecoveryPlan,packet:RecoveryPacket,authorities:Authority[],
 previousAuthorities:Authority[],original:{journal:Journal;window:WindowRecord},version:string,fallbackVersion:string,now=Date.now(),terminal?:TerminalRecovery){
 const {payload}=readAuthorizedPayload(packet.authorization,authorities);
 const approval=payload as Approval;
 const old=packet.previous,source=old.proof;
 const verified=verifyHistoricalPromotion(old,plan.provider,previousAuthorities,now);
 need(approval.schema==='smartkpi.fallback-preparation.v1'&&approval.operation==='prepare-rollback'&&
  ['stage-fallback','stage-primary','native-close-primary','rollback'].includes(plan.operation)&&
  plan.releaseId!==verified.releaseId&&plan.releaseId===approval.releaseId&&
  isDeepStrictEqual(approval.provider,plan.provider)&&(terminal?completedUnderLease(plan,approval.lease,terminal,now):isDeepStrictEqual(approval.lease,plan.lease))&&
  Date.parse(plan.lease.startsAt)<=now&&now<Date.parse(plan.lease.expiresAt)&&
  isDeepStrictEqual(approval.pair,plan.pair)&&isDeepStrictEqual(verified.pair,plan.pair)&&
  sameDeployment(verified.target,plan.predecessor)&&isDeepStrictEqual(source.journal,original.journal)&&
  isDeepStrictEqual(source.window,original.window)&&approval.previousSha256===sha256(JSON.stringify(old))&&
  Date.parse(verified.event.occurredAt)<=Date.parse(approval.lease.startsAt),'RECOVERY_SOURCE_MISMATCH');
 const {selection}=releaseSelection(plan,version);
 need(verified.event.version===version&&version!==fallbackVersion&&semanticVersion(fallbackVersion)===approval.fallbackVersion&&
  selection.actorId===approval.actorId&&selection.actorId===verified.actorId&&
  selection.issueIds.every(id=>verified.event.issueIds.includes(id)),'RECOVERY_TARGET_MISMATCH');
 return {fallbackVersion,previous:old};
}

export function assertRecoveryDelivery(recovery:ReturnType<typeof verifyRecovery>|undefined,proof:DeliveryProof,stages:(Journal|undefined)[]){
 if(!recovery){
  need(!proof.previous&&!proof.journal.recoverySha256&&!stages.some(s=>s?.recoverySha256),'RECOVERY_HISTORY_REQUIRED');
  return;
 }
 need(isDeepStrictEqual(proof.previous,recovery.previous)&&!!proof.journal.releaseCenterSha256&&
  stages.length===2&&stages.every(s=>s?.status==='STAGED_AND_BOUND'&&s.recoverySha256===proof.journal.recoverySha256&&
   s.releaseCenterSha256===proof.journal.releaseCenterSha256),'RECOVERY_SELECTION_CHANGED');
}

export function assertRecoveryTarget(operation:string,stages:(Journal|undefined)[],digest?:string){
 const marked=stages.filter(j=>j?.recoverySha256!==undefined);
 if(!digest&&!marked.length)return;
 need(!!digest&&/^[a-f0-9]{64}$/.test(digest)&&
  ['stage-fallback','stage-primary','native-close-primary','native-close-fallback','native-reopen-fallback','rollback'].includes(operation)&&
  stages.every(j=>!j||j.recoverySha256===digest),'RECOVERY_FALLBACK_ONLY');
}
