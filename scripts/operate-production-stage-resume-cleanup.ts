import {readFileSync, realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {need, sha256, type EvidenceFile} from '../server/production-host.ts';
import {preserveCleanupTarget, readStageCleanupTarget, readStageResumeCleanupPermit, validateStageCleanupWitness} from '../server/production-stage-resume-cleanup.ts';
import {observeWindow, saveWindow, sendWindowChange, windowRetryOf, type WindowRecord} from '../server/production-window.ts';
import {checkedFile, cliFor, external, historicalStageAuthorities, hostConfig, inspectRoute, json, probeHealth, verifyServing, verifyStageIdentity, withProductionHostLock} from './operate-production-release.ts';

async function cleanupStageResume(command: string, envelope: string) {
  need(command === 'apply' || command === 'reconcile' || command === 'retry', 'PRODUCTION_HOST_STAGE_CLEANUP_COMMAND_INVALID');
  const host = hostConfig();
  const {plan, permitSha256, issuer} = readStageResumeCleanupPermit(json(external(envelope)),host.provider,host.authorities,Date.now(),command === 'reconcile');
  const candidate = realpathSync(plan.verification.candidateRepo);
  external(envelope,candidate);
  external(process.env.SMARTKPI_PRODUCTION_HOST_FILE!,candidate);
  const directory = external(host.stateDirectory,candidate);
  const cli = cliFor(host,candidate);

  return withProductionHostLock(directory,plan,async () => {
    function readEvidence(ref:EvidenceFile) {
      const bytes=readFileSync(checkedFile(ref,candidate));
      need(bytes.length>0 && bytes.length<=1024*1024 && sha256(bytes)===ref.sha256,'PRODUCTION_HOST_EVIDENCE_DIGEST_MISMATCH');
      return JSON.parse(bytes.toString('utf8')) as unknown;
    }
    const context=plan.unappliedClose || plan.firstUnappliedClose || host.firstCloseCleanup
      ? {issuer,stageAuthorities:historicalStageAuthorities(host),readEvidence,firstCloseCleanup:host.firstCloseCleanup} : undefined;
    const inspect=()=>readStageCleanupTarget(directory,plan,permitSha256,command,host.unappliedHistory,context);
    const target=inspect();
    const routeScope = {...plan,lease:target.history.lease};
    function verifyRoute() {
      const route = inspectRoute(cli,host,routeScope,null,target.expectedStages);
      need(route.deployments.length === 0,'PRODUCTION_HOST_STAGE_CLEANUP_PROVIDER_INVENTORY_CHANGED');
      verifyServing(cli,host,route,plan.predecessor);
      return route.autoAssignCustomDomains;
    }
    async function observe(before = verifyRoute()) {
      for (const stage of target.expectedStages) {
        verifyStageIdentity(cli,host,stage.permit,stage.journal,stage.deployment,stage.host);
      }
      need(await probeHealth(host),'PRODUCTION_HOST_CANONICAL_SMOKE_FAILED');
      need(verifyRoute() === before,'PRODUCTION_HOST_STAGE_CLEANUP_ASSIGNMENT_CHANGED');
      return before;
    }
    const before = verifyRoute();
    if (command === 'reconcile' || (command === 'retry' && before)) return observeWindow(directory,target.current,await observe(before));
    validateStageCleanupWitness(plan,readEvidence(plan.databaseWitness),Date.now(),target.expectedReadback);
    await observe(before);
    const confirmed=inspect();
    need(Date.now() < Date.parse(plan.lease.expiresAt),'PRODUCTION_HOST_LEASE_EXPIRED_BEFORE_ASSIGNMENT');
    const expiresAt=validateStageCleanupWitness(plan,readEvidence(plan.databaseWitness),Date.now(),confirmed.expectedReadback);
    preserveCleanupTarget(target.archive,target.originalBytes);
    const request: WindowRecord = {releaseId:plan.releaseId,project:host.provider.project,pair:plan.pair,leaseReference:plan.lease.reference,
      initial:plan.predecessor,target:plan.predecessor,action:'cleanup',status:'REQUESTED',requestedAt:new Date().toISOString(),resumedFrom:target.history,
      cleanup:{permitSha256,previousWindowSha256:plan.previousWindowSha256,lease:plan.lease},
      ...(command === 'retry' && {retryOf:windowRetryOf(target.current)})};
    if (before) {
      saveWindow(directory,request);
      return observeWindow(directory,request,true);
    }
    const path = '/v9/projects/' + host.provider.project + '?' + new URLSearchParams({teamId:host.provider.teamId});
    return sendWindowChange(directory,request,expiresAt,enabled => {
      need(enabled,'PRODUCTION_HOST_STAGE_CLEANUP_ASSIGNMENT_ON_REQUIRED');
      cli(['api',path,'--method','PATCH','--input','-','--raw'],{input:JSON.stringify({autoAssignCustomDomains:true})});
    },observe);
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [command,envelope,...extra] = process.argv.slice(2);
  try {
    need(command && envelope && !extra.length,'PRODUCTION_HOST_STAGE_CLEANUP_COMMAND_INVALID');
    const result = await cleanupStageResume(command,envelope);
    console.log(JSON.stringify(result));
    if (result.status === 'REQUEST_NOT_APPLIED') process.exitCode = 1;
  } catch (error) {
    const code = error instanceof Error && /^PRODUCTION_HOST_[A-Z_]+$/.test(error.message) ? error.message : 'PRODUCTION_HOST_STAGE_CLEANUP_OUTCOME_UNCONFIRMED';
    console.error(JSON.stringify({status:'BLOCKED',code}));
    process.exitCode = 1;
  }
}
