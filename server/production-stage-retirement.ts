import {createPublicKey, randomBytes} from 'node:crypto';
import {closeSync, existsSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  checkedPackaging, deploymentHost, deploymentId, need, readAuthorizedPayload, readPermit, requirePermitScope,
  sha256, utc, validateDatabaseWitness,
  type Authority, type EvidenceFile, type Immutable, type Journal, type Permit, type PermitScope, type Provider,
} from './production-host.ts';
import {assertNoReleaseFollowOnIntent} from './production-stage-resume.ts';
import {matchesWindow, sameDeployment, windowArchivePath, type WindowRecord} from './production-window.ts';

const operation = 'retire-partial-stage';
const digest = /^[a-f0-9]{64}$/;
const roundId = /^[a-f0-9]{8,32}$/;
const maximumLeaseMs = 30 * 60_000;
const maximumWitnessAgeMs = 5 * 60_000;

type SignedEnvelope = {keyId: string; payload: string; signature: string};
type ReadEvidence = (reference: EvidenceFile) => Buffer;
type OriginalJournal = Journal & {host: string; binding?: unknown};
type FallbackPermit = Permit & {assignmentWindow?: unknown};

export type StageRetirementPermit = PermitScope & {
  schema: 'smartkpi.production-stage-retirement.v1';
  operation: typeof operation;
  approvalReference: string;
  baseEpoch: number;
  fallback: Immutable;
  originalPermit: EvidenceFile;
  abortPermit: EvidenceFile;
  originalJournalSha256: string;
  originalWindowSha256: string;
};

type AuthorizedRetirement = {plan: StageRetirementPermit; permitSha256: string; authorization: SignedEnvelope};

export type StageRetirementReceipt = {
  schema: 'smartkpi.production-stage-retirement-receipt.v1';
  status: 'STAGE_RETIRED_UNBOUND';
  authorization: SignedEnvelope;
  authorizationSha256: string;
  evidence: {
    originalPermitSha256: string;
    abortPermitSha256: string;
    originalJournalSha256: string;
    originalWindowSha256: string;
    databaseWitnessSha256: string;
  };
  verifiedAt: string;
};

function validReference(reference: EvidenceFile | undefined) {
  return typeof reference?.file === 'string' && reference.file.trim().length > 0 &&
    reference.file.length <= 4096 && digest.test(reference.sha256);
}

export function readStageRetirementPermit(
  input: unknown, provider: Provider, authorities: readonly Authority[], at = Date.now(), historical = false,
): AuthorizedRetirement {
  const {payload, permitSha256} = readAuthorizedPayload(input, authorities);
  const {keyId, signature, payload: signedPayload} = input as SignedEnvelope;
  const plan = payload as StageRetirementPermit;
  const authority = authorities.find(row => row.keyId === keyId);
  need(authority?.operations.length === 1 && authority.operations[0] === operation,
    'PRODUCTION_HOST_DEDICATED_STAGE_RETIREMENT_AUTHORITY_REQUIRED');
  need(plan.schema === 'smartkpi.production-stage-retirement.v1' && plan.operation === operation &&
    typeof plan.approvalReference === 'string' && plan.approvalReference.trim().length > 0 &&
    plan.approvalReference.length <= 4096 && Number.isSafeInteger(plan.baseEpoch) && plan.baseEpoch > 0 &&
    validReference(plan.originalPermit) && validReference(plan.abortPermit) &&
    plan.originalPermit.sha256 !== plan.abortPermit.sha256 &&
    digest.test(plan.originalJournalSha256) && digest.test(plan.originalWindowSha256),
  'PRODUCTION_HOST_EXACT_STAGE_RETIREMENT_REQUIRED');
  requirePermitScope(plan, provider, at, historical);
  need(plan.fallback?.candidate === plan.pair.fallback && deploymentId.test(plan.fallback.deployment) &&
    plan.fallback.deployment !== plan.predecessor.deployment &&
    Date.parse(plan.lease.expiresAt) - Date.parse(plan.lease.startsAt) <= maximumLeaseMs,
  'PRODUCTION_HOST_STAGE_RETIREMENT_SCOPE_INVALID');
  return {plan, permitSha256, authorization: {keyId, payload: signedPayload, signature}};
}

export function assertDistinctStageRetirementAuthority(
  {authorization}: AuthorizedRetirement, currentAuthorities: readonly Authority[], originalAuthorities: readonly Authority[],
) {
  const retirementAuthority = currentAuthorities.find(authority => authority.keyId === authorization.keyId);
  need(retirementAuthority, 'PRODUCTION_HOST_DEDICATED_STAGE_RETIREMENT_AUTHORITY_REQUIRED');
  const der = (authority: Authority) => createPublicKey(authority.publicKeyPem).export({type: 'spki', format: 'der'});
  const retirementKey = der(retirementAuthority);
  const otherCurrent = currentAuthorities.filter(authority => authority.keyId !== retirementAuthority.keyId);
  need(![...otherCurrent, ...originalAuthorities].some(authority =>
    authority.keyId === retirementAuthority.keyId || der(authority).equals(retirementKey)),
  'PRODUCTION_HOST_DEDICATED_STAGE_RETIREMENT_AUTHORITY_REQUIRED');
}

function stateBytes(path: string) {
  const file = lstatSync(path);
  need(file.isFile() && file.size > 0 && file.size <= 1024 * 1024, 'PRODUCTION_HOST_STAGE_RETIREMENT_STATE_FILE_INVALID');
  return readFileSync(path);
}

function evidenceJson(reference: EvidenceFile, readEvidence: ReadEvidence) {
  const bytes = readEvidence(reference);
  need(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 1024 * 1024 &&
    sha256(bytes) === reference.sha256, 'PRODUCTION_HOST_STAGE_RETIREMENT_EVIDENCE_CHANGED');
  return JSON.parse(bytes.toString('utf8')) as unknown;
}

function matchesOriginal(plan: StageRetirementPermit, original: Permit) {
  return original.operation === 'stage-fallback' && original.releaseId === plan.releaseId &&
    original.pair.primary === plan.pair.primary && original.pair.fallback === plan.pair.fallback &&
    sameDeployment(original.predecessor, plan.predecessor) && original.lease.reference !== plan.lease.reference;
}

function readOriginalAbort(plan: StageRetirementPermit, original: Permit, originalKeyId: string, window: WindowRecord,
  originalAuthorities: readonly Authority[], readEvidence: ReadEvidence) {
  const abortEnvelope = evidenceJson(plan.abortPermit, readEvidence) as SignedEnvelope;
  const abortAt = Date.parse(window.requestedAt);
  const {plan: abort} = readPermit(abortEnvelope, plan.provider, originalAuthorities, abortAt) as {plan: FallbackPermit};
  const abortAuthority = originalAuthorities.find(authority => authority.keyId === abortEnvelope.keyId);
  need(abortAuthority?.operations.includes('assignment-window') && matchesOriginal(plan, abort) && abortEnvelope.keyId === originalKeyId &&
    abort.lease.reference === original.lease.reference && abort.lease.operator === original.lease.operator &&
    abort.lease.startsAt === original.lease.startsAt && abort.lease.expiresAt === original.lease.expiresAt &&
    (Array.isArray(abort.assignmentWindow) && abort.assignmentWindow.length === 1 && abort.assignmentWindow[0] === 'abort') &&
    abort.artifact?.archiveSha256 === original.artifact?.archiveSha256 &&
    abort.artifact?.inputSha256 === original.artifact?.inputSha256 &&
    abort.artifact?.packaging.sha256 === original.artifact?.packaging.sha256 &&
    original.artifact?.writers.every(expected => abort.artifact?.writers.some(actual =>
      actual.store === expected.store && actual.identitySha256 === expected.identitySha256)),
  'PRODUCTION_HOST_ORIGINAL_STAGE_RETIREMENT_ABORT_PERMIT_CHANGED');
  const witness = evidenceJson(abort.databaseWitness, readEvidence);
  need(validateDatabaseWitness(abort, witness, {}, abortAt) === plan.baseEpoch,
    'PRODUCTION_HOST_ORIGINAL_STAGE_RETIREMENT_ABORT_EPOCH_CHANGED');
}

export function readOriginalPartialStage(
  directory: string, plan: StageRetirementPermit, originalAuthorities: readonly Authority[],
  readEvidence: ReadEvidence, at = Date.now(),
) {
  const archivePath = windowArchivePath(directory, plan.releaseId);
  assertNoReleaseFollowOnIntent(directory, plan.releaseId);
  need(!existsSync(join(directory, plan.releaseId + '-stage-primary.json')) &&
    !existsSync(windowArchivePath(directory, plan.releaseId, true)), 'PRODUCTION_HOST_STAGE_RETIREMENT_NOT_PARTIAL');

  const archiveBytes = stateBytes(archivePath);
  const journalBytes = stateBytes(join(directory, plan.releaseId + '-stage-fallback.json'));
  need(sha256(archiveBytes) === plan.originalWindowSha256 && sha256(journalBytes) === plan.originalJournalSha256,
    'PRODUCTION_HOST_STAGE_RETIREMENT_ORIGINALS_CHANGED');
  const window = JSON.parse(archiveBytes.toString('utf8')) as WindowRecord;
  const journal = JSON.parse(journalBytes.toString('utf8')) as OriginalJournal;
  need(utc(journal?.requestedAt) && utc(window?.requestedAt) && typeof window.observedAt === 'string' && utc(window.observedAt) &&
    Date.parse(journal.requestedAt) <= Date.parse(window.requestedAt) &&
    Date.parse(window.requestedAt) <= Date.parse(window.observedAt) &&
    Date.parse(window.observedAt) <= Date.parse(plan.lease.startsAt) && Date.parse(window.observedAt) <= at,
  'PRODUCTION_HOST_STAGE_RETIREMENT_HISTORY_TIME_INVALID');

  const originalEnvelope = evidenceJson(plan.originalPermit, readEvidence) as SignedEnvelope;
  const {plan: original, permitSha256} = readPermit(originalEnvelope, plan.provider, originalAuthorities, Date.parse(journal.requestedAt));
  need(matchesOriginal(plan, original) && window.status === 'RESTORED' && window.action === 'abort' &&
    window.resumedFrom === undefined && window.cleanup === undefined &&
    matchesWindow(window, original) && sameDeployment(window.initial, plan.predecessor) &&
    sameDeployment(window.target, plan.predecessor),
  'PRODUCTION_HOST_STAGE_RETIREMENT_ORIGINAL_WINDOW_NOT_RESTORED');
  const artifact = original.artifact!;
  const packaging = checkedPackaging(original, evidenceJson(artifact.packaging, readEvidence));
  need(journal.releaseId === plan.releaseId && journal.operation === 'stage-fallback' &&
    journal.project === plan.provider.project && journal.pair?.primary === plan.pair.primary &&
    journal.pair.fallback === plan.pair.fallback && sameDeployment(journal.predecessor, plan.predecessor) &&
    journal.status === 'READY_AWAITING_BINDING' && journal.binding === undefined && journal.verifiedAt === undefined &&
    journal.permitSha256 === permitSha256 && journal.leaseReference === original.lease.reference &&
    journal.leaseExpiresAt === original.lease.expiresAt && journal.databaseEpoch === plan.baseEpoch &&
    journal.deployment === plan.fallback.deployment && deploymentHost.test(journal.host) && journal.host !== plan.provider.domain &&
    digest.test(journal.nonce ?? '') && typeof journal.expiresAt === 'string' && utc(journal.expiresAt) &&
    Date.parse(journal.expiresAt) > Date.parse(journal.requestedAt) && Date.parse(journal.expiresAt) <= Date.parse(original.lease.expiresAt) &&
    journal.archiveSha256 === artifact.archiveSha256 && journal.inputSha256 === artifact.inputSha256 &&
    journal.packaging?.run === packaging.run && journal.packaging.artifactId === packaging.artifactId,
  'PRODUCTION_HOST_STAGE_RETIREMENT_ORIGINAL_FALLBACK_MISMATCH');

  const originalWitness = evidenceJson(original.databaseWitness, readEvidence);
  need(validateDatabaseWitness(original, originalWitness, {}, Date.parse(journal.requestedAt)) === plan.baseEpoch,
    'PRODUCTION_HOST_ORIGINAL_STAGE_RETIREMENT_DISPATCH_EPOCH_CHANGED');
  readOriginalAbort(plan, original, originalEnvelope.keyId, window, originalAuthorities, readEvidence);
  return {originalPermit: original, journal, window};
}

export function validateStageRetirementWitness(plan: StageRetirementPermit, input: unknown, at = Date.now()) {
  const row = input as {
    schema: string; operation: string; releaseId: string; databaseProject: string; scopeSha256: string; database: string;
    sessionUser: string; effectiveUser: string; phase: string; epoch: number; activeDeployment: string; cutoff: unknown; observedAt: string;
  };
  need(row?.schema === 'smartkpi.production-stage-retirement-witness.v1' && row.operation === operation &&
    row.releaseId === plan.releaseId && row.databaseProject === plan.provider.databaseProject && row.scopeSha256 === plan.provider.scopeSha256 &&
    row.database === 'postgres' && row.sessionUser === 'postgres' && row.effectiveUser === 'pm_cutover_owner' &&
    row.phase === 'open' && row.epoch === plan.baseEpoch && row.activeDeployment === plan.predecessor.deployment && row.cutoff === null &&
    utc(row.observedAt) && Date.parse(row.observedAt) >= Date.parse(plan.lease.startsAt) &&
    Date.parse(row.observedAt) <= at && at - Date.parse(row.observedAt) <= maximumWitnessAgeMs,
  'PRODUCTION_HOST_STAGE_RETIREMENT_INCUMBENT_WITNESS_INVALID');
  return row;
}

export function stageRetirementReceiptPath(directory: string, releaseId: string) {
  need(roundId.test(releaseId), 'PRODUCTION_HOST_STAGE_RETIREMENT_ROUND_INVALID');
  return join(directory, releaseId + '-stage-retirement.json');
}

export function makeStageRetirementReceipt(
  {plan, permitSha256, authorization}: AuthorizedRetirement, verifiedAt: string,
): StageRetirementReceipt {
  need(utc(verifiedAt) && Date.parse(verifiedAt) >= Date.parse(plan.lease.startsAt) &&
    Date.parse(verifiedAt) < Date.parse(plan.lease.expiresAt), 'PRODUCTION_HOST_STAGE_RETIREMENT_VERIFIED_TIME_INVALID');
  return {
    schema: 'smartkpi.production-stage-retirement-receipt.v1',
    status: 'STAGE_RETIRED_UNBOUND',
    authorization,
    authorizationSha256: permitSha256,
    evidence: {
      originalPermitSha256: plan.originalPermit.sha256,
      abortPermitSha256: plan.abortPermit.sha256,
      originalJournalSha256: plan.originalJournalSha256,
      originalWindowSha256: plan.originalWindowSha256,
      databaseWitnessSha256: plan.databaseWitness.sha256,
    },
    verifiedAt,
  };
}

export function publishStageRetirementReceipt(path: string, receipt: StageRetirementReceipt) {
  const pending = path + '.pending-' + process.pid + '-' + randomBytes(8).toString('hex');
  const descriptor = openSync(pending, 'wx');
  try {
    try {
      writeFileSync(descriptor, JSON.stringify(receipt) + '\n');
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    linkSync(pending, path);
  } finally {
    unlinkSync(pending);
  }
}

export function readStageRetirementReceipt(
  input: unknown, directory: string, provider: Provider, retirementAuthorities: readonly Authority[],
  originalAuthorities: readonly Authority[], readEvidence: ReadEvidence, at = Date.now(),
) {
  const receipt = input as StageRetirementReceipt;
  need(receipt?.schema === 'smartkpi.production-stage-retirement-receipt.v1' && receipt.status === 'STAGE_RETIRED_UNBOUND' &&
    utc(receipt.verifiedAt) && Date.parse(receipt.verifiedAt) <= at, 'PRODUCTION_HOST_STAGE_RETIREMENT_RECEIPT_INVALID');
  const verifiedAt = Date.parse(receipt.verifiedAt);
  const signed = readStageRetirementPermit(receipt.authorization, provider, retirementAuthorities, verifiedAt);
  assertDistinctStageRetirementAuthority(signed, retirementAuthorities, originalAuthorities);
  const {plan, permitSha256} = signed;
  const expected = makeStageRetirementReceipt(signed, receipt.verifiedAt);
  need(receipt.authorizationSha256 === expected.authorizationSha256 &&
    Object.entries(expected.evidence).every(([name, value]) => receipt.evidence?.[name as keyof StageRetirementReceipt['evidence']] === value),
  'PRODUCTION_HOST_STAGE_RETIREMENT_RECEIPT_EVIDENCE_CHANGED');
  const original = readOriginalPartialStage(directory, plan, originalAuthorities, readEvidence, verifiedAt);
  validateStageRetirementWitness(plan, evidenceJson(plan.databaseWitness, readEvidence), verifiedAt);
  return {plan, permitSha256, receipt, ...original};
}