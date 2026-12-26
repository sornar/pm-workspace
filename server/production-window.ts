import {randomBytes} from 'node:crypto';
import {existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {need, sha256, type Immutable, type Permit} from './production-host.ts';
import {readUnappliedHistory, type UnappliedHistory} from './production-unapplied.ts';

export type WindowAction = 'open' | 'resume' | 'restore' | 'abort' | 'cleanup';
export type StageResumeWindow = {
  permitSha256: string;
  archiveSha256: string;
  journalSha256: Record<'primary' | 'fallback', string>;
  lease: Permit['lease'];
  baseEpoch: number;
  afterNotApplied?: UnappliedHistory;
};
export type StageResumeCleanupWindow = {permitSha256:string; previousWindowSha256:string; lease:Permit['lease']};
export type WindowRecord = {
  releaseId: string;
  project: string;
  pair: Permit['pair'];
  leaseReference: string;
  recoverySha256?: string;
  initial: Immutable;
  target: Immutable;
  action: WindowAction;
  status: 'REQUESTED' | 'OPEN' | 'RESTORED';
  requestedAt: string;
  observedAt?: string;
  retryOf?: string;
  resumedFrom?: StageResumeWindow;
  routedReopen?: {lease:Permit['lease']; windowSha256:string; permitSha256:string};
  cleanup?: StageResumeCleanupWindow;
};

type WindowScope = Pick<Permit, 'releaseId' | 'provider' | 'pair' | 'lease'> & {releaseCenter?: {recovery?: {sha256:string}}};

export const sameDeployment = (a: Immutable, b: Immutable) =>
  a?.candidate === b?.candidate && a?.deployment === b?.deployment;

export const windowFile = (directory: string) => join(directory, 'production-assignment-window.json');

export function readWindow(directory: string): WindowRecord | undefined {
  const path = windowFile(directory);
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) as WindowRecord;
}

export function matchesWindow(record: WindowRecord, plan: WindowScope) {
  if(record.routedReopen && (!record.resumedFrom || record.cleanup || record.action!=='restore' || record.status==='OPEN')) return false;
  const lease = record.routedReopen?.lease ?? record.cleanup?.lease ?? record.resumedFrom?.lease;
  return record.releaseId === plan.releaseId && record.project === plan.provider.project &&
    record.recoverySha256 === plan.releaseCenter?.recovery?.sha256 &&
    record.leaseReference === plan.lease.reference && record.pair.primary === plan.pair.primary &&
    record.pair.fallback === plan.pair.fallback && (!(record.resumedFrom || record.cleanup) || (lease?.reference === plan.lease.reference &&
      lease.operator === plan.lease.operator && lease.startsAt === plan.lease.startsAt && lease.expiresAt === plan.lease.expiresAt));
}

export function assertActiveWindow(directory: string, plan: WindowScope) {
  const current = readWindow(directory);
  need(current?.status === 'OPEN' && current.action !== 'cleanup' && (current.action !== 'resume' || current.resumedFrom) && matchesWindow(current, plan),
    'PRODUCTION_HOST_ACTIVE_ASSIGNMENT_WINDOW_REQUIRED');
  if (current.resumedFrom) assertStageResumeHistory(directory, plan.releaseId, current.resumedFrom);
}

export function saveWindow(directory: string, record: WindowRecord) {
  const path = windowFile(directory);
  const temporary = path + '.' + randomBytes(8).toString('hex') + '.tmp';
  writeFileSync(temporary, JSON.stringify(record, null, 2) + '\n', {flag:'wx', flush:true});
  renameSync(temporary, path);
}

export function windowRetryOf(record: WindowRecord) {
  need(record.status === 'REQUESTED' && record.retryOf === undefined, 'PRODUCTION_HOST_ASSIGNMENT_RETRY_ALREADY_USED');
  return sha256(JSON.stringify(record));
}

export function nativeOperationStem(directory:string, releaseId:string, operation:string) {
  const current=readWindow(directory);
  const separate=current?.releaseId===releaseId && current.resumedFrom?.afterNotApplied;
  return releaseId+(separate?'-after-not-applied-':'-')+operation;
}

export function windowArchivePath(directory: string, releaseId: string, resumed: boolean | StageResumeWindow = false) {
  need(/^[a-f0-9]{8,32}$/.test(releaseId), 'PRODUCTION_HOST_ARCHIVE_RELEASE_ID_INVALID');
  const suffix = typeof resumed==='object' && resumed.afterNotApplied ? '-resumed-after-not-applied' : resumed ? '-resumed' : '';
  return join(directory, 'production-assignment-window-' + releaseId + suffix + '.json');
}

export function assertStageResumeHistory(directory: string, releaseId: string, source: StageResumeWindow) {
  if (source.afterNotApplied) readUnappliedHistory(directory,releaseId,source.afterNotApplied);
  const archive = windowArchivePath(directory, releaseId);
  need(existsSync(archive) && sha256(readFileSync(archive)) === source.archiveSha256 &&
    (['fallback', 'primary'] as const).every(slot => {
      const journal = join(directory, releaseId + '-stage-' + slot + '.json');
      return existsSync(journal) && sha256(readFileSync(journal)) === source.journalSha256[slot];
    }), 'PRODUCTION_HOST_RESUME_HISTORY_CHANGED');
}

export function archiveWindow(directory: string, record: WindowRecord) {
  need(record.status === 'RESTORED',
    'PRODUCTION_HOST_PREVIOUS_WINDOW_NOT_RESTORED');
  const archive = windowArchivePath(directory, record.releaseId, record.resumedFrom);
  const bytes = JSON.stringify(record, null, 2) + '\n';
  if (existsSync(archive)) {
    need(readFileSync(archive, 'utf8') === bytes, 'PRODUCTION_HOST_WINDOW_ARCHIVE_CONFLICT');
  } else writeFileSync(archive, bytes, {flag:'wx', flush:true});
}

export function windowTarget(action: WindowAction, plan: Permit): Immutable {
  if (action === 'restore') {
    need((plan.operation === 'promote' || plan.operation === 'rollback') && plan.staged,
      'PRODUCTION_HOST_FINAL_ROUTE_PERMIT_REQUIRED');
    return plan.staged[plan.operation === 'promote' ? 'primary' : 'fallback'];
  }
  need(plan.operation === 'stage-fallback', 'PRODUCTION_HOST_INITIAL_STAGE_PERMIT_REQUIRED');
  return plan.predecessor;
}

const wantsAssignmentOn = (action: WindowAction) => action === 'restore' || action === 'abort' || action === 'cleanup';

export function observeWindow(directory: string, record: WindowRecord, assignmentEnabled: boolean) {
  const desired = wantsAssignmentOn(record.action);
  if (assignmentEnabled !== desired) {
    need(record.status === 'REQUESTED', 'PRODUCTION_HOST_ASSIGNMENT_CHANGED_AFTER_VERIFICATION');
    return {...record, status:'REQUEST_NOT_APPLIED' as const};
  }
  const status = desired ? 'RESTORED' : 'OPEN';
  if (record.status === status) {
    if (status === 'RESTORED') archiveWindow(directory, record);
    return record;
  }
  need(record.status === 'REQUESTED', 'PRODUCTION_HOST_INCONSISTENT_WINDOW_JOURNAL');
  const verified: WindowRecord = {...record, status, observedAt:new Date().toISOString()};
  saveWindow(directory, verified);
  if (status === 'RESTORED') archiveWindow(directory, verified);
  return verified;
}

export async function sendWindowChange(directory: string, request: WindowRecord, expiry: string,
  changeSetting: (enabled: boolean) => void, observe: () => Promise<boolean>) {
  need(request.status === 'REQUESTED' && Date.now() < Date.parse(expiry), 'PRODUCTION_HOST_LEASE_EXPIRED_BEFORE_ASSIGNMENT');
  saveWindow(directory, request);
  need(Date.now() < Date.parse(expiry), 'PRODUCTION_HOST_LEASE_EXPIRED_BEFORE_ASSIGNMENT');
  try { changeSetting(wantsAssignmentOn(request.action)); } catch {
    // The provider may have applied a setting before its response was lost.
  }
  return observeWindow(directory, request, await observe());
}
