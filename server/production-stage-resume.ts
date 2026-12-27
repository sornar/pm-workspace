import {existsSync, lstatSync, readFileSync, readdirSync} from 'node:fs';
import {basename, join} from 'node:path';
import {nativeLanes} from './production-native.ts';
import type {EditorReadback} from './production-native-editor.ts';
import {isDeepStrictEqual} from 'node:util';
import {readProtectedRecord, readUnappliedHistory, requireUnappliedScope, verifyCloseRefresh, verifyCleanupClose, verifyUnappliedClose, type CleanupCloseProof, type UnappliedPolicy, type UnappliedProof} from './production-unapplied.ts';
import {releaseSelection, type CenterScope} from './release-issue-gate.ts';
import {
  checkedPackaging, deploymentHost, deploymentId, freshDatabaseWitness, need, readAuthorizedPayload, readPermit, requirePermitScope, sha256, utc,
  type Authority, type Binding, type EvidenceFile, type Immutable, type Journal, type Permit, type PermitScope, type Provider, type Slot,
} from './production-host.ts';
import {assertStageResumeHistory, matchesWindow, readWindow, sameDeployment, windowArchivePath, type StageResumeWindow, type WindowRecord} from './production-window.ts';

const slots = ['fallback', 'primary'] as const;
const digest = /^[a-f0-9]{64}$/;

export type StageResumePermit = PermitScope & {
  schema: 'smartkpi.production-stage-window-resume.v1';
  operation: 'resume-stage-window';
  approvalReference: string;
  baseEpoch: number;
  staged: Record<Slot, Immutable>;
  originalWindowSha256: string;
  afterNotApplied?: UnappliedProof;
  originalStages: Record<Slot, {permit: EvidenceFile; journalSha256: string}>;
};

type OriginalStage = {permit: Permit; journal: Journal; binding: Binding; writerOids: Record<string, string>};
export type StageResumeCommand = 'apply' | 'reconcile' | 'retry';

const checkpointStep = /^(?:(?:close|route|reopen|verify|restore)-(?:primary|fallback)|recovery)\.json$/;

export function stageResumeCheckpointPrefix(plan: Pick<StageResumePermit,'releaseId'|'lease'>) {
  const {reference,operator,startsAt,expiresAt} = plan.lease;
  return `${plan.releaseId}-pipeline-resumed-${sha256(JSON.stringify([reference,operator,startsAt,expiresAt]))}`;
}

export function assertNoIncompatibleStageResumeCheckpoints(directory: string, releaseId: string, currentPrefix?: string) {
  const prefix = releaseId + '-pipeline-';
  need(!readdirSync(directory).map(name=>name.toLowerCase()).some(name => name.startsWith(prefix) && (!currentPrefix || !name.startsWith(currentPrefix + '-')) &&
    checkpointStep.test(name.slice(prefix.length).replace(/^resumed-[a-f0-9]{64}-/,''))), 'PRODUCTION_HOST_STAGE_RESUME_INCOMPATIBLE_CHECKPOINT');
}

export function assertNoReleaseFollowOnIntent(directory: string, releaseId: string, retained?:StageResumeWindow['afterNotApplied']) {
  assertNoIncompatibleStageResumeCheckpoints(directory, releaseId);
  if (retained) readUnappliedHistory(directory,releaseId,retained);
  need(!readdirSync(directory).map(name=>name.toLowerCase()).some(name => name === releaseId + '-promote.json' ||
    name === releaseId + '-rollback.json' || name.startsWith(releaseId+'-after-not-applied-') ||
    (!retained && name.startsWith(releaseId + '-native-'))), 'PRODUCTION_HOST_STAGE_RESUME_FOLLOW_ON_INTENT_EXISTS');
}

export function readStageResumePermit(input: unknown, provider: Provider, authorities: readonly Authority[], at = Date.now(), historical = false) {
  const {payload, permitSha256} = readAuthorizedPayload(input, authorities);
  const plan = payload as StageResumePermit;
  need(plan.schema === 'smartkpi.production-stage-window-resume.v1' && plan.operation === 'resume-stage-window' &&
    typeof plan.approvalReference === 'string' && plan.approvalReference.trim().length > 0 && plan.approvalReference.length <= 4096 &&
    Number.isSafeInteger(plan.baseEpoch) && plan.baseEpoch > 0 && digest.test(plan.originalWindowSha256), 'PRODUCTION_HOST_EXACT_STAGE_RESUME_REQUIRED');
  requirePermitScope(plan, provider, at, historical);
  if (plan.afterNotApplied!==undefined) requireUnappliedScope(plan.afterNotApplied,(input as {keyId:string}).keyId,authorities);
  need(slots.every(slot => {
    const origin = plan.originalStages?.[slot];
    const staged = plan.staged?.[slot];
    return staged?.candidate === plan.pair[slot] && deploymentId.test(staged.deployment) && staged.deployment !== plan.predecessor.deployment &&
      typeof origin?.permit?.file === 'string' && origin.permit.file.length > 0 && digest.test(origin.permit.sha256) && digest.test(origin.journalSha256);
  }) && plan.staged.primary.deployment !== plan.staged.fallback.deployment, 'PRODUCTION_HOST_EXACT_STAGE_RESUME_PAIR_REQUIRED');
  return {plan, permitSha256};
}

function readAbortedResume(directory:string, plan:StageResumePermit, proof:UnappliedProof, original:Record<Slot,OriginalStage>,
  history:StageResumeWindow, readEvidence:(ref:EvidenceFile)=>unknown, at:number, policy?:UnappliedPolicy) {
  need(policy?.releaseId===plan.releaseId && policy.windowSha256===proof.windowSha256 &&
    policy.signedReadbackSha256===proof.signedReadbackSha256 && Array.isArray(policy.authorities),
  'PRODUCTION_HOST_UNAPPLIED_HISTORY_REQUIRED');
  const {plan:prior,permitSha256}=readStageResumePermit(readEvidence(proof.resumePermit),plan.provider,policy.authorities,at,true);
  need(!prior.afterNotApplied && prior.releaseId===plan.releaseId && prior.baseEpoch===plan.baseEpoch &&
    isDeepStrictEqual(prior.pair,plan.pair) && isDeepStrictEqual(prior.staged,plan.staged) &&
    isDeepStrictEqual(prior.predecessor,plan.predecessor) && isDeepStrictEqual(prior.originalStages,plan.originalStages) &&
    prior.originalWindowSha256===plan.originalWindowSha256 && prior.lease.reference!==plan.lease.reference &&
    prior.lease.reference!==original.primary.permit.lease.reference && prior.approvalReference!==plan.approvalReference &&
    Date.parse(prior.lease.expiresAt)<=Date.parse(plan.lease.startsAt), 'PRODUCTION_HOST_UNAPPLIED_LEASE_MISMATCH');
  const verified=verifyUnappliedClose(directory,plan,proof,prior,policy.authorities,original.fallback.permit,readEvidence,at);
  const {archived,abort,createdAt,observed,writers}=verified;
  need(slots.every(slot=>original[slot].journal.releaseCenterSha256===verified.selection &&
    releaseSelection(original[slot].permit,verified.version).digest===verified.selection),
  'PRODUCTION_HOST_UNAPPLIED_STAGE_SELECTION_CHANGED');
  const requested=Date.parse(archived.requestedAt);
  const expected={...history,permitSha256,lease:prior.lease};
  need(archived.action==='abort' && archived.status==='RESTORED' && matchesWindow(archived,prior) &&
    !archived.cleanup && !archived.retryOf && !archived.recoverySha256 && isDeepStrictEqual(archived.resumedFrom,expected) &&
    sameDeployment(archived.initial,plan.predecessor) && sameDeployment(archived.target,plan.predecessor) &&
    utc(archived.requestedAt) && utc(archived.observedAt) && requested<Date.parse(prior.lease.expiresAt) &&
    requested<=Date.parse(archived.observedAt!) && Date.parse(archived.observedAt!)<=Date.parse(plan.lease.startsAt),
  'PRODUCTION_HOST_UNAPPLIED_WINDOW_MISMATCH');
  const checkpoint=JSON.parse(readProtectedRecord(directory,stageResumeCheckpointPrefix(prior)+'-resume-window.json'));
  need(checkpoint.round===plan.releaseId && checkpoint.project===plan.provider.project && checkpoint.step==='resume-window' &&
    checkpoint.status==='OPEN' && checkpoint.resumePermitSha256===permitSha256 && checkpoint.recoverySha256===undefined,
  'PRODUCTION_HOST_UNAPPLIED_CHECKPOINT_MISMATCH');
  const before=readEvidence(prior.databaseWitness) as {observedAt:string};
  const initial=validateStageResumeDatabase(prior,before,original,Date.parse(before.observedAt));
  const after=validateStageResumeDatabase(prior,readEvidence(abort.databaseWitness),original,requested);
  need(initial.cutoff==null && after.cutoff==null && Date.parse(before.observedAt)<=createdAt && observed<=Date.parse(after.observedAt) &&
    writers.every(w=>after.writers.some(actual=>actual.slot===w.slot && actual.store===w.store && actual.oid===w.oid &&
      actual.identitySha256===w.identitySha256 && actual.passwordExpiresAt===w.passwordExpiresAt)),
  'PRODUCTION_HOST_UNAPPLIED_DATABASE_MISMATCH');
  history.afterNotApplied=verified.history;
  return {archived,history,original};
}

export function assertResumeEntry(directory:string, plan:StageResumePermit, startingNewLease:boolean) {
  assertNoIncompatibleStageResumeCheckpoints(directory,plan.releaseId);
  const prefix=stageResumeCheckpointPrefix(plan);
  need(!readdirSync(directory).some(name=>{
    const file=name.toLowerCase();
    return file===plan.releaseId+'-promote.json' || file===plan.releaseId+'-rollback.json' ||
      file.startsWith(plan.releaseId+'-after-not-applied-') ||
      file==='production-assignment-window-'+plan.releaseId+'-resumed-after-not-applied.json' ||
      (startingNewLease && file.startsWith(prefix+'-'));
  }), 'PRODUCTION_HOST_STAGE_RESUME_FOLLOW_ON_INTENT_EXISTS');
}

export function readOriginalStagePair(directory: string, plan: StageResumePermit, permitSha256: string,
  authorities: readonly Authority[], readEvidence: (ref: EvidenceFile) => unknown, at = Date.now(), policy?:UnappliedPolicy) {
  assertResumeEntry(directory,plan,false);
  return readStageHistory(directory,plan,permitSha256,authorities,readEvidence,at,policy);
}

// Read-only replay for the separate, pinned routed-primary recovery. This
// cannot supply an entry to resume-window, abort, cleanup or a second route.
export function readRoutedStageHistory(directory:string, plan:StageResumePermit, permitSha256:string,
  authorities:readonly Authority[], readEvidence:(ref:EvidenceFile)=>unknown, at:number, priorOpen?:WindowRecord) {
  const window=priorOpen??readWindow(directory);
  need(!plan.afterNotApplied && window?.status==='OPEN' && window.action==='resume' &&
    window.resumedFrom?.permitSha256===permitSha256 && matchesWindow(window,plan) &&
    existsSync(join(directory,plan.releaseId+'-promote.json')) && !existsSync(join(directory,plan.releaseId+'-rollback.json')),
  'PRODUCTION_HOST_ROUTED_HISTORY_REQUIRED');
  const result=readStageHistory(directory,plan,permitSha256,authorities,readEvidence,at,undefined,priorOpen?'delivered':'routed');
  need(isDeepStrictEqual(result.history,window.resumedFrom),'PRODUCTION_HOST_ROUTED_WINDOW_CHANGED');
  return result.original;
}

function originalHistory(plan:StageResumePermit, permitSha256:string):StageResumeWindow {
  return {permitSha256, archiveSha256:plan.originalWindowSha256, lease:plan.lease, baseEpoch:plan.baseEpoch,
    journalSha256:{fallback:plan.originalStages.fallback.journalSha256, primary:plan.originalStages.primary.journalSha256}};
}

function readStageHistory(directory:string, plan:StageResumePermit, permitSha256:string,
  authorities:readonly Authority[], readEvidence:(ref:EvidenceFile)=>unknown, at:number, policy?:UnappliedPolicy, routed?:'routed'|'delivered') {
  const history=originalHistory(plan,permitSha256);
  assertStageResumeHistory(directory, plan.releaseId, history);
  if (!plan.afterNotApplied) {
    need(existsSync(windowArchivePath(directory, plan.releaseId, true))===(routed==='delivered'), 'PRODUCTION_HOST_STAGE_RESUME_FOLLOW_ON_INTENT_EXISTS');
    if (!routed) assertNoReleaseFollowOnIntent(directory, plan.releaseId);
  }
  const {archived,original}=readStageArtifacts(directory,plan,authorities,readEvidence,at);
  if (plan.afterNotApplied) {
    const result=readAbortedResume(directory,plan,plan.afterNotApplied,original,history,readEvidence,at,policy);
    need(Date.parse(archived.observedAt!)<=Date.parse(result.archived.resumedFrom!.lease.startsAt),
      'PRODUCTION_HOST_UNAPPLIED_HISTORY_ORDER');
    return result;
  }
  return {archived, history, original};
}

// Verify the immutable stages independently of any permission to start a window.
function readStageArtifacts(directory:string, plan:StageResumePermit, authorities:readonly Authority[],
  readEvidence:(ref:EvidenceFile)=>unknown, at:number) {
  const archived = JSON.parse(readFileSync(windowArchivePath(directory, plan.releaseId), 'utf8')) as WindowRecord;
  need(archived.releaseId === plan.releaseId && archived.project === plan.provider.project && !archived.resumedFrom && archived.action === 'abort' &&
    archived.status === 'RESTORED' && archived.leaseReference !== plan.lease.reference && archived.pair.primary === plan.pair.primary &&
    archived.pair.fallback === plan.pair.fallback && sameDeployment(archived.initial, plan.predecessor) && sameDeployment(archived.target, plan.predecessor) &&
    utc(archived.requestedAt) && utc(archived.observedAt) && Date.parse(archived.requestedAt) <= Date.parse(archived.observedAt!) &&
    Date.parse(archived.observedAt!) <= Date.parse(plan.lease.startsAt), 'PRODUCTION_HOST_ORIGINAL_STAGE_WINDOW_NOT_RESTORED');

  const original = {} as Record<Slot, OriginalStage>;
  for (const slot of slots) {
    const {plan: permit, permitSha256: originalSha} = readPermit(readEvidence(plan.originalStages[slot].permit), plan.provider, authorities, at, true);
    const artifact = permit.artifact;
    need(permit.operation === 'stage-' + slot && artifact && permit.releaseId === plan.releaseId &&
      permit.pair.primary === plan.pair.primary && permit.pair.fallback === plan.pair.fallback && sameDeployment(permit.predecessor, plan.predecessor) &&
      permit.lease.reference === archived.leaseReference && Date.parse(permit.lease.startsAt) <= Date.parse(archived.requestedAt) &&
      Date.parse(archived.requestedAt) < Date.parse(permit.lease.expiresAt), 'PRODUCTION_HOST_ORIGINAL_STAGE_PERMIT_CHANGED');
    const packaging = checkedPackaging(permit, readEvidence(artifact.packaging));
    const journal = JSON.parse(readFileSync(join(directory, plan.releaseId + '-stage-' + slot + '.json'), 'utf8')) as Journal & {host?: string; binding?: Binding};
    const binding = journal.binding;
    const target = plan.staged[slot];
    need(journal.status === 'STAGED_AND_BOUND' && journal.releaseId === plan.releaseId && journal.operation === permit.operation &&
      journal.project === plan.provider.project && journal.pair.primary === plan.pair.primary && journal.pair.fallback === plan.pair.fallback &&
      journal.permitSha256 === originalSha && journal.leaseReference === permit.lease.reference && journal.leaseExpiresAt === permit.lease.expiresAt &&
      sameDeployment(journal.predecessor, plan.predecessor) && journal.databaseEpoch === plan.baseEpoch &&
      utc(journal.requestedAt) && utc(journal.verifiedAt) && Date.parse(journal.requestedAt) >= Date.parse(permit.lease.startsAt) &&
      Date.parse(journal.verifiedAt!) >= Date.parse(journal.requestedAt) && Date.parse(journal.verifiedAt!) <= Date.parse(archived.requestedAt) &&
      utc(journal.expiresAt) && Date.parse(journal.expiresAt!) > Date.parse(journal.requestedAt) && Date.parse(journal.expiresAt!) <= Date.parse(permit.lease.expiresAt) &&
      digest.test(journal.nonce ?? '') && journal.archiveSha256 === artifact.archiveSha256 && journal.inputSha256 === artifact.inputSha256 &&
      journal.packaging?.run === packaging.run && journal.packaging.artifactId === packaging.artifactId && journal.deployment === target.deployment &&
      binding && sameDeployment(binding, target) && binding.host === journal.host && deploymentHost.test(binding.host ?? '') &&
      binding.archiveSha256 === artifact.archiveSha256 && Array.isArray(binding.writers) && binding.writers.length === 3 &&
      artifact.writers.every(expected => binding.writers.some(actual => actual.store === expected.store && actual.identitySha256 === expected.identitySha256)),
    'PRODUCTION_HOST_ORIGINAL_STAGE_BINDING_CHANGED');
    const witness = freshDatabaseWitness(permit, readEvidence(permit.databaseWitness), Date.parse(journal.requestedAt));
    need(witness.phase === 'open' && witness.epoch === plan.baseEpoch && witness.activeDeployment === plan.predecessor.deployment &&
      witness.writers.every(writer => writer.activatedEpoch === null) && artifact.writers.every(expected => witness.writers.some(actual =>
        actual.slot === slot && actual.store === expected.store && actual.identitySha256 === expected.identitySha256)),
    'PRODUCTION_HOST_ORIGINAL_STAGE_DATABASE_CHANGED');
    const writerOids = Object.fromEntries(witness.writers.map(writer => [writer.identitySha256, writer.oid]));
    original[slot] = {permit, journal, binding, writerOids};
  }
  const {lease: fallbackLease} = original.fallback.permit;
  const {lease: primaryLease} = original.primary.permit;
  need(fallbackLease.operator === primaryLease.operator && fallbackLease.startsAt === primaryLease.startsAt &&
    fallbackLease.expiresAt === primaryLease.expiresAt && original.primary.journal.nonce !== original.fallback.journal.nonce &&
    new Set(slots.flatMap(slot => original[slot].binding.writers.map(writer => writer.identitySha256))).size === 6 &&
    Object.entries(original.primary.writerOids).every(([identity, oid]) => original.fallback.writerOids[identity] === oid),
  'PRODUCTION_HOST_ORIGINAL_STAGE_PAIR_CONFLICT');
  return {archived,original};
}

export type FirstCloseCleanupPolicy = {
  releaseId:string;
  baseEpoch:number;
  approvalReference:string;
  permitSha256:string;
  checkpointSha256:string;
  rosterSha256:string;
  authorities:Authority[];
};
type CleanupHistorySource = {kind:'first'; policy:FirstCloseCleanupPolicy} | {kind:'second'; policy:UnappliedPolicy};

export function verifyCleanupHistory(directory:string, previous:WindowRecord, proof:CleanupCloseProof,
  source:CleanupHistorySource, stageAuthorities:readonly Authority[], readEvidence:(ref:EvidenceFile)=>unknown,
  provider:Provider, verification:PermitScope['verification'], at:number) {
  const {releaseId:id, resumedFrom:history}=previous;
  const first=source.kind==='first';
  const pinned=first ? source.policy : source.policy.cleanupOnly;
  need(pinned && history && (first ? history.afterNotApplied===undefined : !!history.afterNotApplied) &&
    previous.action==='resume' && previous.status==='OPEN' && !previous.routedReopen &&
    !previous.cleanup && !previous.retryOf && !previous.recoverySha256 && utc(previous.observedAt) &&
    Date.parse(history.lease.startsAt)<=Date.parse(previous.requestedAt) &&
    Date.parse(previous.requestedAt)<=Date.parse(previous.observedAt!) &&
    Date.parse(previous.observedAt!)<Date.parse(history.lease.expiresAt),'PRODUCTION_HOST_CLEANUP_OPEN_WINDOW_REQUIRED');
  assertNoIncompatibleStageResumeCheckpoints(directory,id);
  const files=readdirSync(directory);
  const prohibited=[id+'-promote',id+'-rollback'];
  if (first) prohibited.push(id+'-after-not-applied-',id+'-routed-',id+'-recover-',id+'-stage-retirement',
    'production-assignment-window-'+id+'-resumed-after-not-applied');
  need(!files.some(name=>prohibited.some(prefix=>name.toLowerCase().startsWith(prefix))),
    'PRODUCTION_HOST_STAGE_RESUME_FOLLOW_ON_INTENT_EXISTS');

  const {plan:resume,permitSha256}=readStageResumePermit(readEvidence(proof.resumePermit),provider,pinned.authorities,at,true);
  need((first ? resume.afterNotApplied===undefined : !!resume.afterNotApplied) &&
    matchesWindow(previous,resume) && sameDeployment(resume.predecessor,previous.initial) &&
    isDeepStrictEqual(resume.verification,verification) && permitSha256===history.permitSha256,
  'PRODUCTION_HOST_CLEANUP_RESUME_MISMATCH');
  const checkpoint=stageResumeCheckpointPrefix(resume)+'-resume-window.json';
  const record=JSON.parse(readProtectedRecord(directory,checkpoint,first ? source.policy.checkpointSha256 : undefined));
  need(record.round===id && record.project===previous.project && record.step==='resume-window' &&
    record.status==='OPEN' && record.resumePermitSha256===permitSha256 && record.recoverySha256===undefined,
  'PRODUCTION_HOST_UNAPPLIED_CHECKPOINT_MISMATCH');

  let original:Record<Slot,OriginalStage>, rosterSha256:string;
  const allowed=[checkpoint];
  if (first) {
    need(source.policy.approvalReference.trim()!==resume.approvalReference.trim(),'PRODUCTION_HOST_FIRST_CLEANUP_APPROVAL_REQUIRED');
    need(isDeepStrictEqual(originalHistory(resume,permitSha256),history),'PRODUCTION_HOST_CLEANUP_RESUME_MISMATCH');
    assertStageResumeHistory(directory,id,history);
    original=readStageArtifacts(directory,resume,stageAuthorities,readEvidence,at).original;
    rosterSha256=source.policy.rosterSha256;
  } else {
    const verified=readStageHistory(directory,resume,permitSha256,stageAuthorities,readEvidence,at,source.policy);
    const priorLease=verified.archived.resumedFrom?.lease;
    need(priorLease && history.afterNotApplied,'PRODUCTION_HOST_UNAPPLIED_HISTORY_REQUIRED');
    need(isDeepStrictEqual(verified.history,history),'PRODUCTION_HOST_CLEANUP_RESUME_MISMATCH');
    allowed.push(stageResumeCheckpointPrefix({releaseId:id,lease:priorLease})+'-resume-window.json');
    original=verified.original;
    rosterSha256=history.afterNotApplied.rosterSha256;
  }
  const resumed=files.filter(name=>name.toLowerCase().startsWith(id+(first ? '-pipeline-' : '-pipeline-resumed-')));
  need(resumed.length===allowed.length && allowed.every(name=>resumed.includes(name)),'PRODUCTION_HOST_STAGE_RESUME_INCOMPATIBLE_CHECKPOINT');
  const selection=original.primary.journal.releaseCenterSha256;
  need(selection && original.fallback.journal.releaseCenterSha256===selection,'PRODUCTION_HOST_CLEANUP_RESUME_MISMATCH');
  if (first) {
    const plans:((Permit|StageResumePermit)&{releaseCenter?:CenterScope})[]=[resume,original.fallback.permit,original.primary.permit];
    need(plans.every(plan=>plan.releaseCenter && !plan.releaseCenter.recovery &&
      releaseSelection(plan,plan.releaseCenter.version).digest===selection),'PRODUCTION_HOST_FIRST_CLEANUP_SELECTION_CHANGED');
  }
  const before=validateStageResumeDatabase(resume,readEvidence(resume.databaseWitness),original,Date.parse(previous.requestedAt));
  const row=verifyCleanupClose(directory,resume,proof,pinned.authorities,readEvidence,at,{
    kind:source.kind, rosterSha256,selection,openedAt:Date.parse(previous.observedAt!),
  });
  if (!first && history.afterNotApplied) {
    const initial=readUnappliedHistory(directory,id,history.afterNotApplied);
    const originalRow=JSON.parse(initial.observation.payload).readback as EditorReadback;
    need(isDeepStrictEqual(originalRow.cohorts,row.cohorts),'PRODUCTION_HOST_CLEANUP_ROSTER_CHANGED');
  }
  need(before.cutoff==null && before.writers.every(writer=>row.cohorts.find(group=>group.name===writer.slot)?.writers.some(actual=>
    actual.store===writer.store && actual.oid===writer.oid && actual.identitySha256===writer.identitySha256 &&
    actual.passwordExpiresAt===writer.passwordExpiresAt)),'PRODUCTION_HOST_UNAPPLIED_DATABASE_MISMATCH');
  const expectedStages=first ? slots.map(slot=>{
    const {permit,journal,binding}=original[slot];
    return {deployment:binding.deployment,nonce:journal.nonce!,host:binding.host!,permit,journal};
  }) : [];
  return {row,expectedStages};
}

export function requireStageResumeWindow(command: StageResumeCommand, current: WindowRecord | undefined, archived: WindowRecord,
  plan: StageResumePermit, permitSha256: string) {
  if (command === 'apply') {
    need(JSON.stringify(current) === JSON.stringify(archived), 'PRODUCTION_HOST_RESUME_REQUIRES_CURRENT_RESTORED_WINDOW');
    return;
  }
  const history = current?.resumedFrom;
  need(history?.afterNotApplied?.windowSha256===plan.afterNotApplied?.windowSha256 &&
    history?.afterNotApplied?.signedReadbackSha256===plan.afterNotApplied?.signedReadbackSha256 &&
    history?.afterNotApplied?.intentSha256===plan.afterNotApplied?.intentSha256,'PRODUCTION_HOST_RESUME_REQUEST_MISMATCH');
  need(current?.action === 'resume' && matchesWindow(current, plan) && history?.permitSha256 === permitSha256 &&
    history.archiveSha256 === plan.originalWindowSha256 && history.baseEpoch === plan.baseEpoch &&
    slots.every(slot => history.journalSha256[slot] === plan.originalStages[slot].journalSha256) &&
    sameDeployment(current.initial, plan.predecessor) && sameDeployment(current.target, plan.predecessor) &&
    (command === 'retry' ? current.status === 'REQUESTED' : ['REQUESTED', 'OPEN'].includes(current.status)), 'PRODUCTION_HOST_RESUME_REQUEST_MISMATCH');
}

export function requireStageResumeTerminal(plan: StageResumePermit, permitSha256: string, slot: Slot, window: WindowRecord|undefined, journal: Journal|undefined) {
  const target = plan.staged[slot];
  const operation = slot === 'primary' ? 'promote' : 'rollback';
  const status = slot === 'primary' ? 'PRODUCTION_VERIFIED' : 'ROLLBACK_VERIFIED';
  need(window?.action === 'restore' && window.status === 'RESTORED' && matchesWindow(window,plan) &&
    window.resumedFrom?.permitSha256 === permitSha256 && window.resumedFrom.baseEpoch === plan.baseEpoch &&
    window.resumedFrom.afterNotApplied?.windowSha256===plan.afterNotApplied?.windowSha256 &&
    sameDeployment(window.initial,plan.predecessor) && sameDeployment(window.target,target) && utc(window.observedAt) &&
    journal?.status === status && journal.operation === operation && journal.releaseId === plan.releaseId && journal.project === plan.provider.project &&
    journal.pair?.primary === plan.pair.primary && journal.pair.fallback === plan.pair.fallback && journal.deployment === target.deployment &&
    journal.leaseReference === plan.lease.reference && journal.leaseExpiresAt === plan.lease.expiresAt &&
    utc(journal.requestedAt) && utc(journal.verifiedAt) && Date.parse(journal.requestedAt) >= Date.parse(plan.lease.startsAt) &&
    Date.parse(journal.verifiedAt!) >= Date.parse(journal.requestedAt) && Date.parse(window.observedAt!) >= Date.parse(journal.verifiedAt!),
  'PRODUCTION_HOST_STAGE_RESUME_TERMINAL_RECEIPTS_REQUIRED');
  return target;
}

type DatabaseRow = ReturnType<typeof freshDatabaseWitness>;

function requireIdleStandby(row:DatabaseRow) {
  need(row.cutoff===null && row.writers.every(writer=>writer.deployment===null && writer.activatedEpoch===null) &&
    row.unresolvedAdmissions===0 && row.unresolvedDispatches===0 && Array.isArray(row.lanes) &&
    row.lanes.length===nativeLanes.length && nativeLanes.every(lane=>row.lanes!.some(item=>item.lane===lane && item.held===false)),
  'PRODUCTION_HOST_UNAPPLIED_DATABASE_NOT_IDLE');
}

// Additional checks for the second resume only. The ordinary phase-specific verifier still runs.
export function requireUnappliedWitness(directory:string, plan:Permit, input:unknown, phase:'abort'|'close'|'reopen', at=Date.now(),
  authorities:readonly Authority[]=[]) {
  const window=readWindow(directory);
  const history=window?.resumedFrom;
  if (window?.releaseId!==plan.releaseId || !history?.afterNotApplied) return;
  need(matchesWindow(window,plan),'PRODUCTION_HOST_UNAPPLIED_LEASE_MISMATCH');
  const {observation}=readUnappliedHistory(directory,plan.releaseId,history.afterNotApplied);
  const old=JSON.parse(observation.payload).readback as EditorReadback;
  const row=freshDatabaseWitness(plan,input,at);
  need(slots.every(slot=>{
    const group=old.cohorts.find(cohort=>cohort.name===slot);
    return group?.writers.length===3 && group.writers.every(w=>row.writers.some(actual=>
      actual.slot===slot && actual.store===w.store && actual.oid===w.oid && actual.identitySha256===w.identitySha256 &&
      (phase==='abort' || actual.deployment===w.deployment)));
  }), 'PRODUCTION_HOST_UNAPPLIED_WRITERS_CHANGED');
  if (phase==='abort') {
    assertNoReleaseFollowOnIntent(directory,plan.releaseId,history.afterNotApplied);
    need(plan.operation==='stage-fallback' && row.epoch===history.baseEpoch && row.activeDeployment===window.initial.deployment,
      'PRODUCTION_HOST_UNAPPLIED_ABORT_REQUIRED');
    requireIdleStandby(row);
    return;
  }

  const slot=plan.operation==='promote'?'primary':'fallback';
  const step=phase+'-'+slot;
  const record=JSON.parse(readProtectedRecord(directory,stageResumeCheckpointPrefix(plan)+'-'+step+'.json'));
  const receipt=record.nativeEvidence;
  const fenceEpoch=row.epoch-Number(phase==='reopen');
  need(record.round===plan.releaseId && record.project===plan.provider.project && record.step===step &&
    record.status==='VERIFIED' && record.resumePermitSha256===history.permitSha256 && record.recoverySha256===undefined &&
    receipt?.epoch===row.epoch && receipt.phase===row.phase && row.phase===(phase==='close'?'closed':'open') &&
    (fenceEpoch===history.baseEpoch || (slot==='fallback' && fenceEpoch===history.baseEpoch+1)) &&
    typeof receipt.witness==='string' && digest.test(receipt.sha256),'PRODUCTION_HOST_UNAPPLIED_NATIVE_CHECKPOINT_REQUIRED');
  const stem=plan.releaseId+'-after-not-applied-native-'+step+'-witness-';
  const name=basename(receipt.witness);
  need(name.startsWith(stem) && join(directory,name)===receipt.witness &&
    lstatSync(receipt.witness,{throwIfNoEntry:false})?.isFile(),'PRODUCTION_HOST_UNAPPLIED_NATIVE_EVIDENCE_REQUIRED');
  const bytes=readFileSync(receipt.witness);
  need(sha256(bytes)===receipt.sha256,'PRODUCTION_HOST_UNAPPLIED_NATIVE_EVIDENCE_CHANGED');
  const native=JSON.parse(bytes.toString('utf8')) as DatabaseRow;
  need(native.releaseId===plan.releaseId && native.operation===plan.operation && native.epoch===row.epoch &&
    native.phase===row.phase && native.activeDeployment===row.activeDeployment &&
    Date.parse(native.observedAt)<=Date.parse(row.observedAt),'PRODUCTION_HOST_UNAPPLIED_NATIVE_EVIDENCE_MISMATCH');
  if (phase==='close' && !(plan.databaseWitness.file===receipt.witness && plan.databaseWitness.sha256===receipt.sha256 &&
    isDeepStrictEqual(native,row))) {
    verifyCloseRefresh(directory,plan,history.afterNotApplied,native,row,authorities,at);
  }
}

export function validateStageResumeDatabase(plan: StageResumePermit, input: unknown, original: Record<Slot, OriginalStage>, at = Date.now()) {
  const row = freshDatabaseWitness({...plan, operation:'stage-fallback'}, input, at);
  if (plan.afterNotApplied) requireIdleStandby(row);
  need(row.phase === 'open' && row.epoch === plan.baseEpoch && row.activeDeployment === plan.predecessor.deployment &&
    row.writers.every(writer => writer.activatedEpoch === null) && slots.every(slot => original[slot].binding.writers.every(expected =>
      row.writers.some(actual => actual.slot === slot && actual.store === expected.store && actual.identitySha256 === expected.identitySha256 &&
        actual.oid === original[slot].writerOids[expected.identitySha256]))),
  'PRODUCTION_HOST_STAGE_RESUME_DATABASE_CHANGED');
  return row;
}
