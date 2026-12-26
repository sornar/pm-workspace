import {existsSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import {requireUnappliedWitness} from '../server/production-stage-resume.ts';
import {fileURLToPath} from 'node:url';
import {
  need, readPermit, validateDatabaseWitness, validateOpenedDatabaseWitness,
  type Journal, type Permit,
} from '../server/production-host.ts';
import {
  archiveWindow, assertActiveWindow, assertStageResumeHistory, matchesWindow, readWindow, sameDeployment, observeWindow, sendWindowChange, windowRetryOf, windowTarget,
  type WindowAction, type WindowRecord,
} from '../server/production-window.ts';
import {
  checkedFile, recoveryProof, recoveryBinding, cliFor, ensureExclusiveInventory, external, hostConfig, inspectRoute, json,
  probeHealth, readBound, releaseVerdict, requireRoutedWitness, verifyServing, withProductionHostLock,
} from './operate-production-release.ts';

type Command = Exclude<WindowAction, 'resume' | 'cleanup'> | 'reconcile' | 'retry';

export async function operateWindow(command: Command, envelope: string) {
  need(['open', 'restore', 'abort', 'reconcile', 'retry'].includes(command), 'PRODUCTION_HOST_WINDOW_COMMAND_INVALID');
  const host = hostConfig();
  const signed = json(external(envelope)) as {keyId:string};
  const {plan} = readPermit(signed, host.provider, host.authorities, Date.now(), command === 'reconcile');
  const allowed = (plan as Permit & {assignmentWindow?: WindowAction[]}).assignmentWindow;
  need(Array.isArray(allowed) && host.authorities.some(a => a.keyId === signed.keyId && a.operations.includes('assignment-window')),
    'PRODUCTION_HOST_ASSIGNMENT_WINDOW_AUTHORITY_REQUIRED');
  const candidate = realpathSync(plan.verification.candidateRepo);
  external(envelope, candidate);
  external(process.env.SMARTKPI_PRODUCTION_HOST_FILE!, candidate);
  const directory = external(host.stateDirectory, candidate);
  const cli = cliFor(host, candidate);

  return withProductionHostLock(directory, {releaseId:plan.releaseId, operation:'window-' + command}, async () => {
    const previous = readWindow(directory);
    const continuing = command === 'retry' || command === 'reconcile';
    if (continuing) need(previous && matchesWindow(previous, plan), 'PRODUCTION_HOST_MATCHING_WINDOW_REQUIRED');
    const action = continuing ? previous!.action : command as WindowAction;
    const routed=host.routedReopen;
    if(routed){
      need(action==='restore' && plan.operation==='promote' && plan.releaseId===routed.releaseId &&
        allowed.length===1 && allowed[0]==='restore' && command!=='retry' &&
        (!continuing || (previous?.routedReopen?.windowSha256===routed.history.windowSha256 &&
          previous.routedReopen.permitSha256===routed.permit.sha256)),
      'PRODUCTION_HOST_ROUTED_RESTORE_ONLY');
    }else need(!previous?.routedReopen || previous.releaseId!==plan.releaseId,'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');
    need(action === 'open' || action === 'abort' || action === 'restore', 'PRODUCTION_HOST_SIGNED_RESUME_COMMAND_REQUIRED');
    if (continuing && previous!.resumedFrom) assertStageResumeHistory(directory, plan.releaseId, previous!.resumedFrom);
    need(allowed.includes(action), 'PRODUCTION_HOST_ASSIGNMENT_ACTION_OUTSIDE_PERMIT');
    const recovery = recoveryBinding(directory,plan);
    if (action === 'open') recoveryProof(host,directory,candidate,plan);
    const target = windowTarget(action, plan);
    const desired = action !== 'open';
    if (continuing) need(sameDeployment(previous!.target, target), 'PRODUCTION_HOST_WINDOW_TARGET_CHANGED');
    if (command === 'retry') need(previous?.status === 'REQUESTED', 'PRODUCTION_HOST_NO_PENDING_WINDOW_REQUEST');

    async function observe() {
      const result = inspectRoute(cli, host, plan, null);
      ensureExclusiveInventory(result, directory, plan);
      verifyServing(cli, host, result, target);
      need(result.deployments.every(row => ['READY','ERROR','CANCELED','BLOCKED'].includes(row.readyState ?? row.state ?? '')),
        'PRODUCTION_HOST_UNFINISHED_DEPLOYMENT_IN_WINDOW');
      need(await probeHealth(host), 'PRODUCTION_HOST_CANONICAL_SMOKE_FAILED');
      return result.autoAssignCustomDomains;
    }

    const before = await observe();
    if (continuing && (before === desired || command === 'reconcile')) {
      return observeWindow(directory, previous!, before);
    }
    if (!continuing) {
      if (action === 'open') {
        need(!previous || (previous.status === 'RESTORED' && previous.releaseId !== plan.releaseId),
          'PRODUCTION_HOST_ASSIGNMENT_WINDOW_ALREADY_CLAIMED');
        if (previous) archiveWindow(directory, previous);
        need(!existsSync(join(directory, 'production-assignment-window-' + plan.releaseId + '.json')),
          'PRODUCTION_HOST_RELEASE_WINDOW_ALREADY_CLOSED');
      } else if(!routed) assertActiveWindow(directory, plan);
      else need(previous?.status==='OPEN' && previous.action==='resume','PRODUCTION_HOST_ROUTED_HISTORY_REQUIRED');
    }
    need(before !== desired, 'PRODUCTION_HOST_INITIAL_ASSIGNMENT_SETTING_CHANGED');

    const witness = json(checkedFile(plan.databaseWitness, candidate));
    function requireFreshWitness() {
      if (action === 'restore') {
        const journal = json(join(directory, plan.releaseId + '-' + plan.operation + '.json')) as Journal;
        const expected = plan.operation === 'promote' ? 'PRODUCTION_VERIFIED' : 'ROLLBACK_VERIFIED';
        need(journal.status === expected && journal.releaseId === plan.releaseId && journal.project === host.provider.project &&
          journal.operation === plan.operation && journal.deployment === target.deployment &&
          journal.pair.primary === plan.pair.primary && journal.pair.fallback === plan.pair.fallback,
          'PRODUCTION_HOST_VERIFIED_CANONICAL_JOURNAL_REQUIRED');
        validateOpenedDatabaseWitness(plan, witness, {
          primary:readBound(directory, plan, 'primary'), fallback:readBound(directory, plan, 'fallback'),
        }, journal);
        requireRoutedWitness(host,directory,candidate,plan,witness,'restore');
      } else validateDatabaseWitness(plan, witness, {});
      if (action==='restore' || action==='abort') requireUnappliedWitness(directory,plan,witness,action==='abort'?'abort':'reopen');
    }
    requireFreshWitness();
    if (action === 'open') releaseVerdict(plan, host, candidate, 'stage-preflight');
    if (action === 'abort') need(sameDeployment(previous!.initial, target) && !['promote','rollback'].some(operation =>
      existsSync(join(directory, plan.releaseId + '-' + operation + '.json'))), 'PRODUCTION_HOST_ABORT_AFTER_ROUTING_FORBIDDEN');
    need(await observe() === before && Date.now() < Date.parse(plan.lease.expiresAt),
      'PRODUCTION_HOST_WINDOW_CHANGED_OR_EXPIRED');
    requireFreshWitness();
    const request: WindowRecord = {
      releaseId:plan.releaseId, project:host.provider.project, pair:plan.pair, leaseReference:plan.lease.reference,
      ...(recovery && {recoverySha256:recovery.sha256}),
      ...(routed && {routedReopen:{lease:plan.lease,windowSha256:routed.history.windowSha256,permitSha256:routed.permit.sha256}}),
      initial:action === 'open' ? target : previous!.initial, target, action, status:'REQUESTED',
      requestedAt:new Date().toISOString(),
      ...(command==='retry' && {retryOf:windowRetryOf(previous!)}),
      ...(action!=='open' && previous?.resumedFrom && {resumedFrom:previous.resumedFrom}),
    };
    const path = '/v9/projects/' + host.provider.project + '?' + new URLSearchParams({teamId:host.provider.teamId});
    return sendWindowChange(directory, request, plan.lease.expiresAt, enabled => {
      cli(['api', path, '--method', 'PATCH', '--input', '-', '--raw'], {input:JSON.stringify({autoAssignCustomDomains:enabled})});
    }, observe);
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [action, envelope, ...extra] = process.argv.slice(2);
  try {
    need(envelope && !extra.length, 'PRODUCTION_HOST_WINDOW_COMMAND_INVALID');
    const result = await operateWindow(action as Command, envelope);
    console.log(JSON.stringify(result));
    if (result.status === 'REQUEST_NOT_APPLIED') process.exitCode = 1;
  } catch (error) {
    const code = error instanceof Error && /^PRODUCTION_HOST_[A-Z_]+$/.test(error.message)
      ? error.message : 'PRODUCTION_HOST_ASSIGNMENT_OUTCOME_UNCONFIRMED';
    console.error(JSON.stringify({status:'BLOCKED', code}));
    process.exitCode = 1;
  }
}
