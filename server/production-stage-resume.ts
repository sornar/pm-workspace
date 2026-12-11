import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {
  checkedPackaging, deploymentHost, deploymentId, freshDatabaseWitness, need, readAuthorizedPayload, readPermit, requirePermitScope, sha256, utc,
  type Authority, type Binding, type EvidenceFile, type Immutable, type Journal, type Permit, type PermitScope, type Provider, type Slot,
} from './production-host.ts';
import {assertStageResumeHistory, matchesWindow, sameDeployment, windowArchivePath, type StageResumeWindow, type WindowRecord} from './production-window.ts';

const slots = ['fallback', 'primary'] as const;
const digest = /^[a-f0-9]{64}$/;

export type StageResumePermit = PermitScope & {
  schema: 'smartkpi.production-stage-window-resume.v1';
  operation: 'resume-stage-window';
  approvalReference: string;
  baseEpoch: number;
  staged: Record<Slot, Immutable>;
  originalWindowSha256: string;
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
  need(!readdirSync(directory).some(name => name.startsWith(prefix) && (!currentPrefix || !name.startsWith(currentPrefix + '-')) &&
    checkpointStep.test(name.slice(prefix.length).replace(/^resumed-[a-f0-9]{64}-/,''))), 'PRODUCTION_HOST_STAGE_RESUME_INCOMPATIBLE_CHECKPOINT');
}

export function assertNoReleaseFollowOnIntent(directory: string, releaseId: string) {
  assertNoIncompatibleStageResumeCheckpoints(directory, releaseId);
  need(!readdirSync(directory).some(name => name === releaseId + '-promote.json' || name === releaseId + '-rollback.json' ||
    name.startsWith(releaseId + '-native-')), 'PRODUCTION_HOST_STAGE_RESUME_FOLLOW_ON_INTENT_EXISTS');
}

export function readStageResumePermit(input: unknown, provider: Provider, authorities: readonly Authority[], at = Date.now(), historical = false) {
  const {payload, permitSha256} = readAuthorizedPayload(input, authorities);
  const plan = payload as StageResumePermit;
  need(plan.schema === 'smartkpi.production-stage-window-resume.v1' && plan.operation === 'resume-stage-window' &&
    typeof plan.approvalReference === 'string' && plan.approvalReference.trim().length > 0 && plan.approvalReference.length <= 4096 &&
    Number.isSafeInteger(plan.baseEpoch) && plan.baseEpoch > 0 && digest.test(plan.originalWindowSha256), 'PRODUCTION_HOST_EXACT_STAGE_RESUME_REQUIRED');
  requirePermitScope(plan, provider, at, historical);
  need(slots.every(slot => {
    const origin = plan.originalStages?.[slot];
    const staged = plan.staged?.[slot];
    return staged?.candidate === plan.pair[slot] && deploymentId.test(staged.deployment) && staged.deployment !== plan.predecessor.deployment &&
      typeof origin?.permit?.file === 'string' && origin.permit.file.length > 0 && digest.test(origin.permit.sha256) && digest.test(origin.journalSha256);
  }) && plan.staged.primary.deployment !== plan.staged.fallback.deployment, 'PRODUCTION_HOST_EXACT_STAGE_RESUME_PAIR_REQUIRED');
  return {plan, permitSha256};
}

export function readOriginalStagePair(directory: string, plan: StageResumePermit, permitSha256: string,
  authorities: readonly Authority[], readEvidence: (ref: EvidenceFile) => unknown, at = Date.now()) {
  const history: StageResumeWindow = {permitSha256, archiveSha256:plan.originalWindowSha256, lease:plan.lease, baseEpoch:plan.baseEpoch,
    journalSha256:{fallback:plan.originalStages.fallback.journalSha256, primary:plan.originalStages.primary.journalSha256}};
  assertStageResumeHistory(directory, plan.releaseId, history);
  need(!existsSync(windowArchivePath(directory, plan.releaseId, true)), 'PRODUCTION_HOST_STAGE_RESUME_FOLLOW_ON_INTENT_EXISTS');
  assertNoReleaseFollowOnIntent(directory, plan.releaseId);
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
  return {archived, history, original};
}

export function requireStageResumeWindow(command: StageResumeCommand, current: WindowRecord | undefined, archived: WindowRecord,
  plan: StageResumePermit, permitSha256: string) {
  if (command === 'apply') {
    need(JSON.stringify(current) === JSON.stringify(archived), 'PRODUCTION_HOST_RESUME_REQUIRES_CURRENT_RESTORED_WINDOW');
    return;
  }
  const history = current?.resumedFrom;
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
    sameDeployment(window.initial,plan.predecessor) && sameDeployment(window.target,target) && utc(window.observedAt) &&
    journal?.status === status && journal.operation === operation && journal.releaseId === plan.releaseId && journal.project === plan.provider.project &&
    journal.pair?.primary === plan.pair.primary && journal.pair.fallback === plan.pair.fallback && journal.deployment === target.deployment &&
    journal.leaseReference === plan.lease.reference && journal.leaseExpiresAt === plan.lease.expiresAt &&
    utc(journal.requestedAt) && utc(journal.verifiedAt) && Date.parse(journal.requestedAt) >= Date.parse(plan.lease.startsAt) &&
    Date.parse(journal.verifiedAt!) >= Date.parse(journal.requestedAt) && Date.parse(window.observedAt!) >= Date.parse(journal.verifiedAt!),
  'PRODUCTION_HOST_STAGE_RESUME_TERMINAL_RECEIPTS_REQUIRED');
  return target;
}

export function validateStageResumeDatabase(plan: StageResumePermit, input: unknown, original: Record<Slot, OriginalStage>, at = Date.now()) {
  const row = freshDatabaseWitness({...plan, operation:'stage-fallback'}, input, at);
  need(row.phase === 'open' && row.epoch === plan.baseEpoch && row.activeDeployment === plan.predecessor.deployment &&
    row.writers.every(writer => writer.activatedEpoch === null) && slots.every(slot => original[slot].binding.writers.every(expected =>
      row.writers.some(actual => actual.slot === slot && actual.store === expected.store && actual.identitySha256 === expected.identitySha256 &&
        actual.oid === original[slot].writerOids[expected.identitySha256]))),
  'PRODUCTION_HOST_STAGE_RESUME_DATABASE_CHANGED');
}
