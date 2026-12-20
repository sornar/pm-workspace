import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {UnappliedPolicy} from './production-unapplied.ts';
import {need, readAuthorizedPayload, requirePermitScope, sha256, utc, type Authority, type Permit, type PermitScope, type Provider} from './production-host.ts';
import {assertNoReleaseFollowOnIntent, type StageResumeCommand} from './production-stage-resume.ts';
import {assertStageResumeHistory, matchesWindow, readWindow, sameDeployment, windowArchivePath, windowFile, type WindowRecord} from './production-window.ts';

const digest = /^[a-f0-9]{64}$/;
const maxCleanupLease = 30 * 60_000;
export type StageResumeCleanupPermit = PermitScope & {
  schema: 'smartkpi.production-stage-resume-cleanup.v1';
  operation: 'cleanup-stage-resume';
  approvalReference: string;
  baseEpoch: number;
  previousResumeLease: Permit['lease'];
  previousResumePermitSha256: string;
  previousWindowSha256: string;
};

export function readStageResumeCleanupPermit(input: unknown, provider: Provider, authorities: readonly Authority[], at = Date.now(), historical = false) {
  const {payload, permitSha256} = readAuthorizedPayload(input, authorities);
  const plan = payload as StageResumeCleanupPermit;
  need(plan.schema === 'smartkpi.production-stage-resume-cleanup.v1' && plan.operation === 'cleanup-stage-resume' &&
    typeof plan.approvalReference === 'string' && plan.approvalReference.trim().length > 0 && plan.approvalReference.length <= 4096 &&
    Number.isSafeInteger(plan.baseEpoch) && plan.baseEpoch > 0 && digest.test(plan.previousResumePermitSha256) &&
    digest.test(plan.previousWindowSha256) && typeof plan.previousResumeLease?.reference === 'string' &&
    typeof plan.previousResumeLease.operator === 'string' && utc(plan.previousResumeLease.startsAt) && utc(plan.previousResumeLease.expiresAt),
  'PRODUCTION_HOST_EXACT_STAGE_CLEANUP_REQUIRED');
  requirePermitScope(plan, provider, at, historical);
  need(plan.lease.reference !== plan.previousResumeLease.reference &&
    Date.parse(plan.lease.expiresAt) - Date.parse(plan.lease.startsAt) <= maxCleanupLease,
  'PRODUCTION_HOST_STAGE_CLEANUP_LEASE_INVALID');
  return {plan, permitSha256};
}

export function readStageCleanupTarget(directory: string, plan: StageResumeCleanupPermit, permitSha256: string,
  command: StageResumeCommand, policy?:UnappliedPolicy) {
  const current = readWindow(directory);
  const retained=current?.resumedFrom?.afterNotApplied;
  if (retained) {
    need(policy?.releaseId===plan.releaseId && policy.windowSha256===retained.windowSha256 &&
      policy.signedReadbackSha256===retained.signedReadbackSha256 &&
      Date.parse(plan.previousResumeLease.expiresAt)<=Date.parse(plan.lease.startsAt),
    'PRODUCTION_HOST_UNAPPLIED_HISTORY_REQUIRED');
  }
  assertNoReleaseFollowOnIntent(directory, plan.releaseId,retained);
  const archive = join(directory, `production-assignment-window-${plan.releaseId}-before-cleanup-${plan.previousWindowSha256}.json`);
  if (command === 'apply') {
    need(current && !existsSync(windowArchivePath(directory, plan.releaseId, current.resumedFrom ?? true)), 'PRODUCTION_HOST_STAGE_CLEANUP_ALREADY_CLOSED');
  } else {
    need(current?.action === 'cleanup' && matchesWindow(current, plan) && current.cleanup?.permitSha256 === permitSha256 &&
      current.cleanup.previousWindowSha256 === plan.previousWindowSha256 && sameDeployment(current.initial, plan.predecessor) &&
      sameDeployment(current.target, plan.predecessor) && (command === 'retry' ? current.status === 'REQUESTED' :
        ['REQUESTED','RESTORED'].includes(current.status)), 'PRODUCTION_HOST_STAGE_CLEANUP_REQUEST_MISMATCH');
  }
  const originalBytes = readFileSync(command === 'apply' ? windowFile(directory) : archive);
  need(sha256(originalBytes) === plan.previousWindowSha256, 'PRODUCTION_HOST_STAGE_CLEANUP_WINDOW_CHANGED');
  const previous = JSON.parse(originalBytes.toString('utf8')) as WindowRecord;
  const history = previous.resumedFrom;
  need(isDeepStrictEqual(history,current?.resumedFrom),'PRODUCTION_HOST_STAGE_CLEANUP_WINDOW_CHANGED');
  const formerLease = previous.cleanup?.lease ?? history?.lease;
  need(history && previous.leaseReference === formerLease?.reference && previous.leaseReference !== plan.lease.reference &&
    previous.releaseId === plan.releaseId && previous.project === plan.provider.project && previous.pair.primary === plan.pair.primary &&
    previous.pair.fallback === plan.pair.fallback && history.baseEpoch === plan.baseEpoch && history.permitSha256 === plan.previousResumePermitSha256 &&
    history.lease.reference === plan.previousResumeLease.reference && history.lease.operator === plan.previousResumeLease.operator &&
    history.lease.startsAt === plan.previousResumeLease.startsAt && history.lease.expiresAt === plan.previousResumeLease.expiresAt &&
    (previous.status === 'OPEN' ? previous.action === 'resume' : previous.status === 'REQUESTED' && ['resume','abort','cleanup'].includes(previous.action)) &&
    sameDeployment(previous.initial, plan.predecessor) && sameDeployment(previous.target, plan.predecessor) &&
    utc(previous.requestedAt) && Date.parse(previous.requestedAt) <= Date.parse(plan.lease.startsAt) &&
    (previous.observedAt === undefined || (utc(previous.observedAt) && Date.parse(previous.observedAt) <= Date.parse(plan.lease.startsAt))),
  'PRODUCTION_HOST_STAGE_CLEANUP_WINDOW_SCOPE_INVALID');
  assertStageResumeHistory(directory, plan.releaseId, history);
  return {current:current!,previous,history,archive,originalBytes};
}

export function preserveCleanupTarget(archive: string, originalBytes: Buffer) {
  if (existsSync(archive)) need(readFileSync(archive).equals(originalBytes), 'PRODUCTION_HOST_STAGE_CLEANUP_ARCHIVE_CONFLICT');
  else writeFileSync(archive, originalBytes, {flag:'wx',flush:true});
}

export function validateStageCleanupWitness(plan: StageResumeCleanupPermit, input: unknown, at = Date.now()) {
  const row = input as {schema:string; operation:string; releaseId:string; databaseProject:string; scopeSha256:string; database:string;
    sessionUser:string; effectiveUser:string; phase:string; epoch:number; activeDeployment:string; cutoff:unknown; observedAt:string};
  need(row?.schema === 'smartkpi.production-stage-resume-cleanup-witness.v1' && row.operation === plan.operation && row.releaseId === plan.releaseId &&
    row.databaseProject === plan.provider.databaseProject && row.scopeSha256 === plan.provider.scopeSha256 && row.database === 'postgres' &&
    row.sessionUser === 'postgres' && row.effectiveUser === 'pm_cutover_owner' && row.phase === 'open' && row.epoch === plan.baseEpoch &&
    row.activeDeployment === plan.predecessor.deployment && row.cutoff === null && utc(row.observedAt) && Date.parse(row.observedAt) >= Date.parse(plan.lease.startsAt) &&
    Date.parse(row.observedAt) <= at && at - Date.parse(row.observedAt) <= 5 * 60_000,
  'PRODUCTION_HOST_STAGE_CLEANUP_INCUMBENT_WITNESS_INVALID');
}
