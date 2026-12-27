import {lstatSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {releaseSelection, type CenterScope} from './release-issue-gate.ts';
import {type freshDatabaseWitness, need, readPermit, sha256, utc, type Authority, type EvidenceFile, type Permit} from './production-host.ts';
import {readNativePermit, type NativePermit} from './production-native.ts';
import {verifyEditorReadback, type EditorHandoff, type EditorReadback} from './production-native-editor.ts';
import type {StageResumePermit} from './production-stage-resume.ts';
import type {WindowRecord} from './production-window.ts';

type Digests = {windowSha256:string; intentSha256:string; signedReadbackSha256:string};
export type UnappliedProof = Digests & {resumePermit:EvidenceFile; closePermit:EvidenceFile; abortPermit:EvidenceFile};
export type UnappliedHistory = Digests & {rosterSha256:string};
export type CleanupCloseProof = Omit<UnappliedProof,'abortPermit'|'windowSha256'>;
export type UnappliedPolicy = Pick<Digests,'windowSha256'|'signedReadbackSha256'> & {
  releaseId:string;
  authorities:Authority[];
  cleanupOnly?:Digests & {resumePermitSha256:string; closePermitSha256:string; authorities:Authority[]};
};

const slots = ['primary','fallback'] as const;
const digest = /^[a-f0-9]{64}$/;

export function requireUnappliedScope(proof:UnappliedProof, keyId:string, authorities:readonly Authority[]) {
  need(authorities.some(key=>key.keyId===keyId && key.operations.includes('resume-after-not-applied')),
    'PRODUCTION_HOST_UNAPPLIED_AUTHORITY_REQUIRED');
  need(proof && [proof.resumePermit,proof.closePermit,proof.abortPermit].every(ref=>
    typeof ref?.file==='string' && ref.file.length>0 && digest.test(ref.sha256)) &&
    [proof.windowSha256,proof.intentSha256,proof.signedReadbackSha256].every(hash=>typeof hash==='string' && digest.test(hash)),
  'PRODUCTION_HOST_UNAPPLIED_PROOF_REQUIRED');
}

// These are protected state files, never paths supplied by the new operator.
export function readProtectedRecord(directory:string, name:string, hash?:string) {
  const path=join(directory,name);
  const stat=lstatSync(path,{throwIfNoEntry:false});
  need(stat?.isFile() && stat.size>0 && stat.size<=1024*1024,'PRODUCTION_HOST_UNAPPLIED_FILE_REQUIRED');
  const bytes=readFileSync(path);
  if (hash!==undefined) need(sha256(bytes)===hash,'PRODUCTION_HOST_UNAPPLIED_HISTORY_CHANGED');
  return bytes.toString('utf8');
}

export function readUnappliedHistory(directory:string, id:string, proof:Digests) {
  need(/^[a-f0-9]{8,32}$/.test(id),'PRODUCTION_HOST_ARCHIVE_RELEASE_ID_INVALID');
  need([proof.windowSha256,proof.intentSha256,proof.signedReadbackSha256].every(hash=>digest.test(hash)),
    'PRODUCTION_HOST_UNAPPLIED_HISTORY_CHANGED');
  const archived=JSON.parse(readProtectedRecord(directory,'production-assignment-window-'+id+'-resumed.json',proof.windowSha256)) as WindowRecord;
  return {archived,...readClosePacket(directory,id,proof,false)};
}

function readClosePacket(directory:string, id:string, proof:Omit<Digests,'windowSha256'>, resumed:boolean) {
  const prefix=id+(resumed?'-after-not-applied-':'-native-');
  const stem=prefix+(resumed?'native-':'')+'close-primary';
  const intent=stem+'-intent.json';
  const handoff=JSON.parse(readProtectedRecord(directory,intent,proof.intentSha256)) as EditorHandoff;
  need(typeof handoff.challenge==='string' && digest.test(handoff.challenge) &&
    digest.test(handoff.sqlSha256) && digest.test(handoff.readbackSqlSha256),'PRODUCTION_HOST_UNAPPLIED_HANDOFF_REQUIRED');
  const packet=stem+'-'+handoff.challenge.slice(0,24);
  const retained=[intent,packet+'.sql',packet+'-readback.sql',packet+'-signed-readback.json'];
  const nativeFiles=readdirSync(directory).filter(name=>name.toLowerCase().startsWith(prefix));
  need(nativeFiles.length===retained.length && retained.every(name=>nativeFiles.includes(name)),
    'PRODUCTION_HOST_STAGE_RESUME_FOLLOW_ON_INTENT_EXISTS');
  readProtectedRecord(directory,retained[1],handoff.sqlSha256);
  readProtectedRecord(directory,retained[2],handoff.readbackSqlSha256);
  const observation=JSON.parse(readProtectedRecord(directory,retained[3],proof.signedReadbackSha256)) as {payload:string};
  return {handoff,observation};
}

export function nativeRosterDigest(plan:NativePermit) {
  return sha256(JSON.stringify([plan.baseEpoch,...[plan.predecessor,plan.staged.primary,plan.staged.fallback].map(cohort=>
    [cohort.candidate,cohort.deployment,cohort.writers.map(w=>[w.store,w.oid,w.identitySha256]).sort()])]));
}

function issueScope(plan:object) {
  return (plan as {releaseCenter?:CenterScope}).releaseCenter;
}

// Re-observation can refresh a closed fence, never replace the completed checkpoint or reissue SQL.
export function verifyCloseRefresh(directory:string, plan:Permit, history:UnappliedHistory,
  original:ReturnType<typeof freshDatabaseWitness>, row:ReturnType<typeof freshDatabaseWitness>,
  authorities:readonly Authority[], at:number) {
  const proof=(plan as Permit & {closeRefresh?:{envelopeSha256:string; observationSha256:string}}).closeRefresh;
  need(proof && digest.test(proof.envelopeSha256) && digest.test(proof.observationSha256) &&
    Date.parse(original.observedAt)<Date.parse(row.observedAt) && isDeepStrictEqual(original.cutoff,row.cutoff),
  'PRODUCTION_HOST_UNAPPLIED_NATIVE_EVIDENCE_MISMATCH');
  const envelope=JSON.parse(readProtectedRecord(directory,plan.releaseId+'-permit-'+proof.envelopeSha256+'.json',proof.envelopeSha256));
  const auth=readNativePermit(envelope,plan.provider,authorities,at);
  const slot=plan.operation==='promote'?'primary':'fallback';
  const close=auth.plan;
  need(close.operation==='native-close-'+slot && close.operatorLogin==='postgres' && close.releaseId===plan.releaseId &&
    isDeepStrictEqual(close.lease,plan.lease) && isDeepStrictEqual(close.pair,plan.pair) && close.fenceEpoch===row.epoch &&
    nativeRosterDigest(close)===history.rosterSha256,'PRODUCTION_HOST_UNAPPLIED_REFRESH_SCOPE_MISMATCH');
  const stem=plan.releaseId+'-after-not-applied-'+close.operation;
  const handoff=JSON.parse(readProtectedRecord(directory,stem+'-intent.json')) as EditorHandoff;
  need(handoff.permitKeyId===envelope.keyId && digest.test(handoff.challenge) && digest.test(handoff.sqlSha256) &&
    digest.test(handoff.readbackSqlSha256),'PRODUCTION_HOST_UNAPPLIED_HANDOFF_REQUIRED');
  const prefix=stem+'-'+handoff.challenge.slice(0,24);
  readProtectedRecord(directory,prefix+'.sql',handoff.sqlSha256);
  readProtectedRecord(directory,prefix+'-readback.sql',handoff.readbackSqlSha256);
  const first=JSON.parse(readProtectedRecord(directory,prefix+'-signed-readback.json'));
  const initial=verifyEditorReadback(auth,handoff,first,authorities,Date.parse(original.observedAt));
  need(initial.status==='VERIFIED' && isDeepStrictEqual(initial.witness,original),'PRODUCTION_HOST_UNAPPLIED_REFRESH_ORIGIN_CHANGED');
  const signed=JSON.parse(readProtectedRecord(directory,prefix+'-refresh-'+proof.observationSha256+'.json',proof.observationSha256));
  const latest=verifyEditorReadback(auth,handoff,signed,authorities,at);
  need(latest.status==='VERIFIED' && isDeepStrictEqual(latest.witness,row),'PRODUCTION_HOST_UNAPPLIED_REFRESH_READBACK_CHANGED');
}

export function verifyUnappliedClose(directory:string, plan:StageResumePermit, proof:UnappliedProof,
  prior:StageResumePermit, authorities:readonly Authority[], fallback:Permit,
  readEvidence:(ref:EvidenceFile)=>unknown, at:number) {
  const {archived,handoff,observation}=readUnappliedHistory(directory,plan.releaseId,proof);
  const closeInput=readEvidence(proof.closePermit) as {keyId:string};
  const auth=readNativePermit(closeInput,plan.provider,authorities,at,true);
  const close=auth.plan;
  const abortInput=readEvidence(proof.abortPermit) as {keyId:string};
  const abort=readPermit(abortInput,plan.provider,authorities,at,true).plan as Permit & {assignmentWindow?:string[]};
  const version=issueScope(close)?.version;
  need(typeof version==='string','PRODUCTION_HOST_UNAPPLIED_SCOPE_MISMATCH');
  const selection=releaseSelection(close,version).digest;
  need([abort,close].every(p=>p.releaseId===prior.releaseId && isDeepStrictEqual(p.lease,prior.lease) &&
    isDeepStrictEqual(p.pair,prior.pair) && isDeepStrictEqual(p.verification,prior.verification)) &&
    [close,abort,prior,plan].every(p=>!issueScope(p)?.recovery &&
      (issueScope(p)===undefined || releaseSelection(p,version).digest===selection)), 'PRODUCTION_HOST_UNAPPLIED_SCOPE_MISMATCH');
  need(abort.operation==='stage-fallback' && isDeepStrictEqual(abort.assignmentWindow,['abort']) &&
    authorities.some(key=>key.keyId===abortInput.keyId && key.operations.includes('assignment-window')) &&
    isDeepStrictEqual(abort.artifact,fallback.artifact) && isDeepStrictEqual(abort.predecessor,prior.predecessor),
  'PRODUCTION_HOST_UNAPPLIED_ABORT_REQUIRED');
  const {observed,writers,createdAt}=verifyExpiredClose(plan,auth,closeInput.keyId,handoff,observation,authorities);
  const history:UnappliedHistory={windowSha256:proof.windowSha256,intentSha256:proof.intentSha256,
    signedReadbackSha256:proof.signedReadbackSha256,rosterSha256:nativeRosterDigest(close)};
  return {archived,history,abort,selection,version,observed,writers,createdAt};
}

function verifyExpiredClose(plan:StageResumePermit, auth:ReturnType<typeof readNativePermit>, keyId:string,
  handoff:EditorHandoff, observation:{payload:string}, authorities:readonly Authority[]) {
  const close=auth.plan;
  need(close.operation==='native-close-primary' && close.operatorLogin==='postgres' && !close.existingFence &&
    close.baseEpoch===plan.baseEpoch && close.predecessor.candidate===plan.predecessor.candidate &&
    close.predecessor.deployment===plan.predecessor.deployment && slots.every(slot=>close.staged[slot].deployment===plan.staged[slot].deployment) &&
    handoff.permitKeyId===keyId && utc(handoff.createdAt),'PRODUCTION_HOST_UNAPPLIED_CLOSE_REQUIRED');

  // The signed time is historical. It can never establish freshness for a new operation.
  const row=JSON.parse(observation.payload).readback as EditorReadback;
  const observed=Date.parse(row?.observedAt);
  const result=verifyEditorReadback(auth,handoff,observation,authorities,observed);
  need(result.status==='NOT_APPLIED' && observed<Date.parse(close.lease.expiresAt) &&
    row.unresolvedAdmissions===0 && row.unresolvedDispatches===0 && row.lanes.every(lane=>!lane.held) &&
    row.cohorts.find(group=>group.name==='predecessor')?.writers.every(writer=>writer.eligible===true),
    'PRODUCTION_HOST_UNAPPLIED_EXPIRED_CLOSE_REQUIRED');
  // The original verifier also accepts registered cohorts. This exception only covers two never-registered stages.
  const writers=slots.flatMap(slot=>{
    const group=row.cohorts.find(item=>item.name===slot);
    const target=close.staged[slot];
    need(group?.registered===0 && group.exact===0 && Array.isArray(group.epochs) && group.epochs.length===0 &&
      Array.isArray(group.writers) && group.writers.length===3 && target.writers.every(writer=>group.writers.some(w=>
        w.slot===slot && w.store===writer.store && w.deployment===target.deployment && w.identitySha256===writer.identitySha256 &&
        w.oid===writer.oid && w.eligible===true && w.activatedEpoch===null && utc(w.passwordExpiresAt) &&
        Date.parse(w.passwordExpiresAt!)>=Date.parse(close.writerValidThrough))), 'PRODUCTION_HOST_UNAPPLIED_WRITERS_CHANGED');
    return group.writers;
  });
  return {observed,writers,createdAt:Date.parse(handoff.createdAt),row};
}

// Historical evidence only. This function never issues a handoff or makes a window reusable.
export function verifyCleanupClose(directory:string, resume:StageResumePermit, proof:CleanupCloseProof,
  authorities:readonly Authority[], readEvidence:(ref:EvidenceFile)=>unknown, at:number,
  expected:{kind:'first'|'second'; rosterSha256:string; selection:string; openedAt:number}) {
  need((expected.kind==='second')===!!resume.afterNotApplied,'PRODUCTION_HOST_CLEANUP_RESUME_MISMATCH');
  const {handoff,observation}=readClosePacket(directory,resume.releaseId,proof,expected.kind==='second');
  const input=readEvidence(proof.closePermit) as {keyId:string};
  const auth=readNativePermit(input,resume.provider,authorities,at,true);
  const close=auth.plan;
  const version=issueScope(close)?.version;
  need(close.releaseId===resume.releaseId && isDeepStrictEqual(close.lease,resume.lease) &&
    isDeepStrictEqual(close.pair,resume.pair) && isDeepStrictEqual(close.verification,resume.verification) &&
    typeof version==='string' && !issueScope(close)?.recovery && releaseSelection(close,version).digest===expected.selection &&
    nativeRosterDigest(close)===expected.rosterSha256,'PRODUCTION_HOST_UNAPPLIED_SCOPE_MISMATCH');
  const {row,createdAt}=verifyExpiredClose(resume,auth,input.keyId,handoff,observation,authorities);
  need(createdAt>=expected.openedAt,'PRODUCTION_HOST_UNAPPLIED_HISTORY_ORDER');
  return row;
}
