import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {need} from '../server/production-host.ts';
import {assertResumeEntry, readOriginalStagePair, readStageResumePermit, requireStageResumeWindow, validateStageResumeDatabase} from '../server/production-stage-resume.ts';
import {assertStageResumeHistory, observeWindow, readWindow, sendWindowChange, windowRetryOf, type WindowRecord} from '../server/production-window.ts';
import {checkedFile, cliFor, external, historicalStageAuthorities, hostConfig, inspectRoute, json, probeHealth, releaseVerdict, verifyProtectedStage, verifyServing, withProductionHostLock} from './operate-production-release.ts';

async function operateStageResume(command: string, envelope: string) {
  need(command === 'apply' || command === 'reconcile' || command === 'retry', 'PRODUCTION_HOST_STAGE_RESUME_COMMAND_INVALID');
  const host = hostConfig();
  const {plan, permitSha256} = readStageResumePermit(json(external(envelope)), host.provider, host.authorities, Date.now(), command === 'reconcile');
  const candidate = realpathSync(plan.verification.candidateRepo);
  external(envelope, candidate);
  external(process.env.SMARTKPI_PRODUCTION_HOST_FILE!, candidate);
  const directory = external(host.stateDirectory, candidate);
  const cli = cliFor(host, candidate);
  const trustedHistory = historicalStageAuthorities(host).map(authority => ({
    ...authority, operations: authority.operations.filter(operation => operation === 'stage-fallback' || operation === 'stage-primary'),
  }));

  return withProductionHostLock(directory, plan, async () => {
    const {archived, history, original} = readOriginalStagePair(directory, plan, permitSha256, trustedHistory,
      ref => json(checkedFile(ref, candidate)),Date.now(),host.unappliedHistory);
    const previous = readWindow(directory);
    requireStageResumeWindow(command, previous, archived, plan, permitSha256);
    if (command!=='apply' && plan.afterNotApplied) need(JSON.stringify(previous!.resumedFrom?.afterNotApplied)===JSON.stringify(history.afterNotApplied),
      'PRODUCTION_HOST_RESUME_REQUEST_MISMATCH');

    const stages = (['fallback', 'primary'] as const).map(slot => original[slot]);
    const expectedStages = stages.map(({binding,journal}) => ({deployment:binding.deployment,nonce:journal.nonce!}));
    function verifyRoute() {
      const route = inspectRoute(cli, host, plan, null, expectedStages);
      need(route.deployments.length === 0, 'PRODUCTION_HOST_STAGE_RESUME_NEW_DEPLOYMENT_IN_WINDOW');
      verifyServing(cli, host, route, plan.predecessor);
      return route.autoAssignCustomDomains;
    }
    async function observe(before = verifyRoute()) {
      const [healthy] = await Promise.all([probeHealth(host), ...stages.map(({permit,journal,binding}) =>
        verifyProtectedStage(cli,host,permit,journal,binding.deployment,binding.host))]);
      need(healthy, 'PRODUCTION_HOST_CANONICAL_SMOKE_FAILED');
      need(verifyRoute() === before, 'PRODUCTION_HOST_STAGE_RESUME_ASSIGNMENT_CHANGED');
      return before;
    }

    const before = verifyRoute();
    if (command === 'reconcile' || (command === 'retry' && before === false)) return observeWindow(directory, previous!, await observe(before));
    need(before, 'PRODUCTION_HOST_STAGE_RESUME_ASSIGNMENT_ALREADY_OFF');
    const witness = json(checkedFile(plan.databaseWitness, candidate));
    validateStageResumeDatabase(plan, witness, original);
    releaseVerdict(plan, host, candidate, 'preflight');
    need(await observe(before), 'PRODUCTION_HOST_STAGE_RESUME_ASSIGNMENT_CHANGED');
    if (plan.afterNotApplied) assertResumeEntry(directory,plan,command==='apply');
    assertStageResumeHistory(directory, plan.releaseId, history);
    validateStageResumeDatabase(plan, witness, original);
    const request: WindowRecord = {releaseId:plan.releaseId, project:host.provider.project, pair:plan.pair, leaseReference:plan.lease.reference,
      initial:plan.predecessor, target:plan.predecessor, action:'resume', status:'REQUESTED', requestedAt:new Date().toISOString(), resumedFrom:history,
      ...(command === 'retry' && {retryOf:windowRetryOf(previous!)})};
    const path = '/v9/projects/' + host.provider.project + '?' + new URLSearchParams({teamId:host.provider.teamId});
    return sendWindowChange(directory, request, plan.lease.expiresAt, enabled => {
      cli(['api', path, '--method', 'PATCH', '--input', '-', '--raw'], {input:JSON.stringify({autoAssignCustomDomains:enabled})});
    }, observe);
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [command, envelope, ...extra] = process.argv.slice(2);
  try {
    need(command && envelope && !extra.length, 'PRODUCTION_HOST_STAGE_RESUME_COMMAND_INVALID');
    const result = await operateStageResume(command, envelope);
    console.log(JSON.stringify(result));
    if (result.status === 'REQUEST_NOT_APPLIED') process.exitCode = 1;
  } catch (error) {
    const code = error instanceof Error && /^PRODUCTION_HOST_[A-Z_]+$/.test(error.message) ? error.message : 'PRODUCTION_HOST_RESUME_OUTCOME_UNCONFIRMED';
    console.error(JSON.stringify({status:'BLOCKED', code}));
    process.exitCode = 1;
  }
}
