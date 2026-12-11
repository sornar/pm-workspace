import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {sha256, type EvidenceFile, type Journal, type Permit, type Provider} from '../server/production-host.ts';
import {assertNoIncompatibleStageResumeCheckpoints, readOriginalStagePair, readStageResumePermit, requireStageResumeTerminal, requireStageResumeWindow, stageResumeCheckpointPrefix, validateStageResumeDatabase, type StageResumePermit} from '../server/production-stage-resume.ts';
import {preserveCleanupTarget, readStageCleanupTarget, readStageResumeCleanupPermit, validateStageCleanupWitness, type StageResumeCleanupPermit} from '../server/production-stage-resume-cleanup.ts';
import {assertActiveWindow, readWindow, saveWindow, sendWindowChange, windowArchivePath, windowRetryOf, type WindowRecord} from '../server/production-window.ts';
import {childAction, pipelineSteps, requiresChildRetry} from '../scripts/run-production-pipeline.ts';

const provider: Provider = {project:'prj_fixture', projectName:'fixture', team:'test', teamId:'team_fixture', domain:'fixture.vercel.app',
  region:'sin1', databaseProject:'abcdefghijklmnopqrst', databasePooler:'aws-1-synthetic.pooler.supabase.com', scopeSha256:'a'.repeat(64)};
const slots = ['fallback', 'primary'] as const;
const pair = {primary:'1'.repeat(40), fallback:'2'.repeat(40)};
const staged = {primary:{deployment:'dpl_Primary',candidate:pair.primary}, fallback:{deployment:'dpl_Fallback', candidate:pair.fallback}};
const predecessor = {deployment:'dpl_Incumbent',candidate:'3'.repeat(40)};
const releaseId = 'a1b2c3d4';

function signer(keyId: string, operations: string[]) {
  const {publicKey,privateKey} = generateKeyPairSync('ed25519');
  const authority = {keyId, operations, publicKeyPem:publicKey.export({type:'spki',format:'pem'}).toString()};
  return {authority, seal(plan: object) {
    const payload = JSON.stringify(plan);
    return {keyId,payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
  }};
}

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(),'smartkpi-resume-'));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const now = Date.now();
  const timestamp = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const oldLease = {reference:'pm-stage-fixture',operator:'fixture-operator',startsAt:timestamp(-90),expiresAt:timestamp(-5)};
  const lease = {reference:'pm-release-fixture',operator:'fixture-operator',startsAt:timestamp(-5),expiresAt:timestamp(60)};
  const oldSigner = signer('fixture-staging',['stage-fallback','stage-primary']);
  const resumeSigner = signer('fixture-resume',['resume-stage-window']);
  const authorities = [oldSigner.authority,resumeSigner.authority];
  const write = (name: string, value: unknown): EvidenceFile => {
    const file = join(directory,name), bytes = JSON.stringify(value,null,2) + '\n';
    writeFileSync(file,bytes);
    return {file,sha256:sha256(bytes)};
  };
  const read = (ref: EvidenceFile): unknown => {
    const bytes = readFileSync(ref.file);
    assert.equal(sha256(bytes),ref.sha256);
    return JSON.parse(bytes.toString());
  };
  const writers = slots.flatMap((slot, i) => (['workspace','kpi','ingress'] as const).map((store,j) => ({slot,store,
    oid:String(1001+i*3+j), eligible:true, activatedEpoch:null, passwordExpiresAt:timestamp(120),identitySha256:sha256(slot+'-'+store)})));
  const witness = {schema:'smartkpi.production-host-database-witness.v1',releaseId,databaseProject:provider.databaseProject,scopeSha256:provider.scopeSha256,
    database:'postgres',sessionUser:'postgres',effectiveUser:'pm_cutover_owner',activeDeployment:predecessor.deployment,phase:'open',epoch:1,writers};
  const verification = {candidateRepo:directory,manifest:write('manifest.json',{}),bundle:write('bundle.json',{}),hostedCi:write('ci.json',{})};
  const history = {releaseId,project:provider.project,pair,leaseReference:oldLease.reference,initial:predecessor,target:predecessor,action:'abort',
    status:'RESTORED',requestedAt:timestamp(-7),observedAt:timestamp(-6)} as const;
  saveWindow(directory,history);
  const archive = write(`production-assignment-window-${releaseId}.json`,history);
  const originalStages = {} as StageResumePermit['originalStages'];
  for (const [i,slot] of slots.entries()) {
    const operation = `stage-${slot}` as const, target = staged[slot];
    const archiveSha256 = sha256('archive-'+slot), inputSha256 = sha256('input-'+slot);
    const packaging = {run:String(12+i),artifactId:42+i,candidate:pair[slot],tree:'4'.repeat(40),ref:'refs/heads/sornar/dev/release/fixture-'+slot,
      toolingCommit:pair[slot],packagerSha256:sha256('tool'),attempt:1,artifactSha256:sha256('zip'),archiveSha256};
    const originalWitness = write(slot+'-db.json',{...witness,operation,observedAt:timestamp(-24+i*2)});
    const slotWriters = writers.filter(writer => writer.slot === slot).map(({store,identitySha256}) => ({store,identitySha256}));
    const permit: Permit = {schema:'smartkpi.production-host-permit.v1',operation,releaseId,provider,pair,predecessor,lease:oldLease,
      verification,databaseWitness:originalWitness,artifact:{directory,archiveSha256,inputSha256,packaging:write(slot+'-package.json',packaging),writers:slotWriters}};
    const envelope = oldSigner.seal(permit);
    const host = slot + '.vercel.app';
    const journal = write(`${releaseId}-${operation}.json`,{releaseId,project:provider.project,pair,predecessor,operation,permitSha256:sha256(envelope.payload),
      status:'STAGED_AND_BOUND',nonce:sha256('nonce-'+slot),leaseReference:oldLease.reference,leaseExpiresAt:oldLease.expiresAt,databaseEpoch:1,
      requestedAt:timestamp(-23+i*2),verifiedAt:timestamp(-22+i*2),expiresAt:oldLease.expiresAt,archiveSha256,inputSha256,packaging,
      deployment:target.deployment,host,binding:{...target,host,archiveSha256,writers:slotWriters}});
    originalStages[slot] = {permit:write(slot+'-signed.json',envelope),journalSha256:journal.sha256};
  }
  const freshWitness = {...witness,operation:'stage-fallback',observedAt:timestamp(-1)};
  const plan: StageResumePermit = {schema:'smartkpi.production-stage-window-resume.v1',operation:'resume-stage-window',approvalReference:'fixture-approved-separate-lease',
    releaseId,provider,pair,predecessor,lease,verification,databaseWitness:write('new-witness.json',freshWitness),baseEpoch:1,staged,
    originalWindowSha256:archive.sha256,originalStages};
  const envelope = resumeSigner.seal(plan);
  const authorize = () => readStageResumePermit(envelope,provider,authorities,now);
  const sources = () => readOriginalStagePair(directory,plan,authorize().permitSha256,authorities,read,now);
  return {directory,now,oldLease,lease,oldSigner,resumeSigner,authorities,plan,envelope,authorize,sources,read,write,timestamp,freshWitness,archive};
}

test('the staged pair binds to its two signed original actions and the fresh native roster in a distinct lease', t => {
  const f = fixture(t);
  const {plan,permitSha256} = f.authorize();
  const {archived,original} = f.sources();
  requireStageResumeWindow('apply',readWindow(f.directory),archived,plan,permitSha256);
  assert.equal(original.fallback.binding.deployment,staged.fallback.deployment);
  assert.equal(original.primary.binding.deployment,staged.primary.deployment);
  validateStageResumeDatabase(plan,f.freshWitness,original,f.now);
  assert.throws(() => validateStageResumeDatabase(plan,{...f.freshWitness,epoch:2},original,f.now),/STAGE_RESUME_DATABASE_CHANGED/);
  assert.throws(() => validateStageResumeDatabase(plan,{...f.freshWitness,observedAt:f.timestamp(-6)},original,f.now),/FRESH_DATABASE_SCOPE/);
  const withReplacedOid = f.freshWitness.writers.map((writer,i) => i===0 ? {...writer,oid:'4321'} : writer);
  assert.throws(() => validateStageResumeDatabase(plan,{...f.freshWitness,writers:withReplacedOid},original,f.now),/STAGE_RESUME_DATABASE_CHANGED/);
});

test('resume requires separate scoped authority, time, integrity and exact deployment IDs', t => {
  const f = fixture(t);
  assert.throws(() => readStageResumePermit(f.oldSigner.seal(f.plan),provider,f.authorities,f.now),/AUTHORITY_OPERATION_MISMATCH/);
  const tampered = {...f.envelope,payload:JSON.stringify({...f.plan,approvalReference:'changed'})};
  assert.throws(() => readStageResumePermit(tampered,provider,f.authorities,f.now),/SIGNATURE_INVALID/);
  assert.throws(() => readStageResumePermit(f.envelope,provider,f.authorities,Date.parse(f.lease.expiresAt)),/SCOPED_LEASE/);
  assert.throws(() => readStageResumePermit(f.envelope,provider,f.authorities,Date.parse(f.lease.startsAt)-1),/SCOPED_LEASE/);
  assert.throws(() => readStageResumePermit(f.resumeSigner.seal({...f.plan,staged:{...staged,primary:{...staged.primary,deployment:staged.fallback.deployment}}}),
    provider,f.authorities,f.now),/EXACT_STAGE_RESUME_PAIR/);
  assert.throws(() => readOriginalStagePair(f.directory,{...f.plan,lease:{...f.lease,reference:f.oldLease.reference}},f.authorize().permitSha256,
    f.authorities,f.read,f.now),/ORIGINAL_STAGE_WINDOW_NOT_RESTORED/);
  assert.throws(() => readOriginalStagePair(f.directory,{...f.plan,lease:{...f.lease,startsAt:f.timestamp(-10)}},f.authorize().permitSha256,
    f.authorities,f.read,f.now),/ORIGINAL_STAGE_WINDOW_NOT_RESTORED/);
  assert.throws(() => readOriginalStagePair(f.directory,{...f.plan,staged:{...staged,primary:{...staged.primary,deployment:'dpl_Other'}}},
    f.authorize().permitSha256,f.authorities,f.read,f.now),/ORIGINAL_STAGE_BINDING_CHANGED/);
  const ref = f.plan.originalStages.fallback.permit;
  const old = f.read(ref) as {payload:string;signature:string};
  const wrongOriginal = f.write('wrong-original.json',{...old,payload:JSON.stringify({...JSON.parse(old.payload),releaseId:'cccccccc'})});
  const changedOriginal = {...f.plan,originalStages:{...f.plan.originalStages,fallback:{...f.plan.originalStages.fallback,permit:wrongOriginal}}};
  assert.throws(() => readOriginalStagePair(f.directory,changedOriginal,f.authorize().permitSha256,f.authorities,f.read,f.now),/SIGNATURE_INVALID/);
});

test('nonterminal route, native and stage intents block use of the original pair', t => {
  const f = fixture(t);
  for (const filename of [`${releaseId}-promote.json`, `${releaseId}-native-close-primary-intent.json`]) {
    const intent = f.write(filename,{status:'REQUESTED'});
    assert.throws(f.sources,/FOLLOW_ON_INTENT_EXISTS/);
    rmSync(intent.file);
  }
  const filename = `${releaseId}-stage-fallback.json`;
  const changed = f.write(filename,{...JSON.parse(readFileSync(join(f.directory,filename),'utf8')),status:'REQUESTED'});
  assert.throws(f.sources,/RESUME_HISTORY_CHANGED/);
  const plan = {...f.plan,originalStages:{...f.plan.originalStages,fallback:{...f.plan.originalStages.fallback,journalSha256:changed.sha256}}};
  assert.throws(() => readOriginalStagePair(f.directory,plan,f.authorize().permitSha256,f.authorities,f.read,f.now),/ORIGINAL_STAGE_BINDING_CHANGED/);
});

test('a lost resume result reconciles one request, preserves originals and closes to a second archive', async t => {
  const f = fixture(t);
  const originalArchiveBytes = readFileSync(f.archive.file);
  const {plan,permitSha256} = f.authorize();
  const {archived,history} = f.sources();
  const step = pipelineSteps('primary-resume')[0];
  assert.equal(childAction(f.directory,releaseId,step),'apply');
  const pending: WindowRecord = {...archived,action:'resume',status:'REQUESTED',leaseReference:f.lease.reference,requestedAt:f.timestamp(0),resumedFrom:history};
  const notApplied = await sendWindowChange(f.directory,pending,f.lease.expiresAt,() => { throw Error('lost response'); },async () => true);
  assert.equal(notApplied.status,'REQUEST_NOT_APPLIED');
  assert.equal(childAction(f.directory,releaseId,step),'reconcile');
  assert.ok(requiresChildRetry(step.tool,'reconcile',notApplied.status));
  assert.throws(() => requireStageResumeWindow('apply',readWindow(f.directory),archived,plan,permitSha256),/CURRENT_RESTORED_WINDOW/);
  requireStageResumeWindow('reconcile',readWindow(f.directory),archived,plan,permitSha256);
  assert.throws(() => requireStageResumeWindow('retry',readWindow(f.directory),archived,plan,sha256('different permit')),/RESUME_REQUEST_MISMATCH/);
  assert.equal((await sendWindowChange(f.directory,{...pending,retryOf:windowRetryOf(readWindow(f.directory)!)},f.lease.expiresAt,
    enabled => assert.equal(enabled,false),async () => false)).status,'OPEN');
  assertActiveWindow(f.directory,plan);
  assert.throws(() => assertActiveWindow(f.directory,{...plan,lease:f.oldLease}),/ACTIVE_ASSIGNMENT_WINDOW/);
  assert.throws(() => assertActiveWindow(f.directory,{...plan,lease:{...f.lease,expiresAt:f.timestamp(70)}}),/ACTIVE_ASSIGNMENT_WINDOW/);
  const open = readWindow(f.directory)!;
  saveWindow(f.directory,{...open,resumedFrom:undefined});
  assert.throws(() => assertActiveWindow(f.directory,plan),/ACTIVE_ASSIGNMENT_WINDOW/);
  saveWindow(f.directory,open);
  assert.throws(() => requireStageResumeWindow('retry',readWindow(f.directory),archived,plan,permitSha256),/RESUME_REQUEST_MISMATCH/);
  assert.ok(pipelineSteps('primary-resume').every(item => !item.operation.startsWith('stage-')));
  const aborted: WindowRecord = {...readWindow(f.directory)!,action:'abort',status:'REQUESTED'};
  assert.equal((await sendWindowChange(f.directory,aborted,f.lease.expiresAt,enabled => assert.equal(enabled,true),async () => true)).status,'RESTORED');
  assert.deepEqual(readFileSync(f.archive.file),originalArchiveBytes);
  assert.ok(JSON.parse(readFileSync(windowArchivePath(f.directory,releaseId,true),'utf8')).resumedFrom);
  assert.throws(f.sources,/FOLLOW_ON_INTENT_EXISTS/);
});

test('legacy and other-lease follow-on checkpoints cannot complete a same-ID resume', t => {
  const f = fixture(t);
  for (const step of pipelineSteps('primary-resume')) f.write(`${releaseId}-pipeline-${step.id}.json`,
    {round:releaseId,project:provider.project,step:step.id,status:step.success[0]});
  const host = f.write('host.json',{schema:'smartkpi.production-host.v1',provider,authorities:f.authorities,stateDirectory:f.directory,
    vercelEntrySha256:'0'.repeat(64),vercelPackageSha256:'0'.repeat(64),packagingWorkflow:'.github/workflows/verify.yml'});
  const cli = spawnSync(process.execPath,['--experimental-strip-types','scripts/run-production-pipeline.ts','primary-resume',releaseId,f.directory],
    {encoding:'utf8',env:{NODE_ENV:'test',SystemRoot:process.env.SystemRoot,SMARTKPI_PRODUCTION_HOST_FILE:host.file}});
  assert.equal(cli.status,1);
  assert.deepEqual(JSON.parse(cli.stderr),{status:'BLOCKED',code:'PRODUCTION_HOST_STAGE_RESUME_INCOMPATIBLE_CHECKPOINT'});
  assert.equal(cli.stdout.trim(),'');
  for (const step of pipelineSteps('primary-resume')) rmSync(join(f.directory,`${releaseId}-pipeline-${step.id}.json`));
  const activePrefix = stageResumeCheckpointPrefix(f.plan);
  const foreignPrefix = stageResumeCheckpointPrefix({...f.plan,lease:{...f.lease,reference:'different-approved-lease'}});
  f.write(`${releaseId}-pipeline-stage-fallback.json`,{status:'STAGED_AND_BOUND'});
  f.write(`${activePrefix}-close-primary.json`,{status:'VERIFIED'});
  assertNoIncompatibleStageResumeCheckpoints(f.directory,releaseId,activePrefix);
  f.write(`${foreignPrefix}-route-primary.json`,{status:'ROUTE_VERIFIED'});
  assert.throws(() => assertNoIncompatibleStageResumeCheckpoints(f.directory,releaseId,activePrefix),/INCOMPATIBLE_CHECKPOINT/);
});

test('terminal resume evidence requires the resumed restore and the exact same-lease verified route receipt', t => {
  const f = fixture(t);
  const {history,archived} = f.sources();
  const permitSha = f.authorize().permitSha256;
  const journal: Journal = {releaseId,operation:'promote',permitSha256:sha256('fixture-promote'),project:provider.project,pair,predecessor,
    requestedAt:f.timestamp(-4),verifiedAt:f.timestamp(-3),status:'PRODUCTION_VERIFIED',deployment:staged.primary.deployment,
    leaseReference:f.lease.reference,leaseExpiresAt:f.lease.expiresAt};
  const restored: WindowRecord = {...archived,action:'restore',leaseReference:f.lease.reference,observedAt:f.timestamp(-2),
    target:staged.primary,resumedFrom:history};
  assert.deepEqual(requireStageResumeTerminal(f.plan,permitSha,'primary',restored,journal),staged.primary);
  assert.throws(() => requireStageResumeTerminal(f.plan,permitSha,'primary',archived,journal),/TERMINAL_RECEIPTS_REQUIRED/);
  assert.throws(() => requireStageResumeTerminal(f.plan,permitSha,'primary',restored,{...journal,leaseReference:f.oldLease.reference}),/TERMINAL_RECEIPTS_REQUIRED/);
  assert.throws(() => requireStageResumeTerminal(f.plan,permitSha,'primary',restored,{...journal,deployment:predecessor.deployment}),/TERMINAL_RECEIPTS_REQUIRED/);
});

test('separately scoped cleanup restores only the exact open incumbent after the resumed lease expires', async t => {
  const f = fixture(t);
  const {archived,history} = f.sources();
  const open: WindowRecord = {...archived,action:'resume',status:'OPEN',leaseReference:f.lease.reference,requestedAt:f.timestamp(-4),
    observedAt:f.timestamp(-3),resumedFrom:history};
  saveWindow(f.directory,open);
  const archivedOriginal = readFileSync(windowArchivePath(f.directory,releaseId));
  const oldOpenBytes = readFileSync(join(f.directory,'production-assignment-window.json'));
  const cleanupLease = {...f.lease,reference:'fixture-cleanup-lease',startsAt:f.timestamp(62),expiresAt:f.timestamp(83)};
  const currentTime = Date.parse(f.timestamp(63));
  const witness = {schema:'smartkpi.production-stage-resume-cleanup-witness.v1',operation:'cleanup-stage-resume',releaseId,
    databaseProject:provider.databaseProject,scopeSha256:provider.scopeSha256,database:'postgres',sessionUser:'postgres',effectiveUser:'pm_cutover_owner',
    phase:'open',epoch:1,activeDeployment:predecessor.deployment,cutoff:null,observedAt:f.timestamp(63)};
  const plan: StageResumeCleanupPermit = {schema:'smartkpi.production-stage-resume-cleanup.v1',operation:'cleanup-stage-resume',approvalReference:'fixture-cleanup-approved',
    releaseId,provider,pair,predecessor,lease:cleanupLease,verification:f.plan.verification,databaseWitness:f.write('cleanup-witness.json',witness),
    baseEpoch:1,previousResumeLease:f.lease,previousResumePermitSha256:history.permitSha256,previousWindowSha256:sha256(oldOpenBytes)};
  const cleanupSigner = signer('fixture-cleanup',['cleanup-stage-resume']);
  const envelope = cleanupSigner.seal(plan), authorities = [...f.authorities,cleanupSigner.authority];
  const {permitSha256} = readStageResumeCleanupPermit(envelope,provider,authorities,currentTime);
  assert.throws(() => readStageResumeCleanupPermit(f.resumeSigner.seal(plan),provider,authorities,currentTime),/AUTHORITY_OPERATION_MISMATCH/);
  assert.throws(() => readStageResumeCleanupPermit(envelope,provider,authorities,Date.parse(cleanupLease.expiresAt)),/SCOPED_LEASE/);
  assert.throws(() => readStageResumeCleanupPermit(cleanupSigner.seal({...plan,lease:{...cleanupLease,expiresAt:f.timestamp(120)}}),provider,authorities,currentTime),/CLEANUP_LEASE_INVALID/);
  validateStageCleanupWitness(plan,witness,currentTime);
  assert.throws(() => validateStageCleanupWitness(plan,{...witness,cutoff:{epoch:1}},currentTime),/INCUMBENT_WITNESS_INVALID/);
  assert.throws(() => validateStageCleanupWitness(plan,{...witness,activeDeployment:staged.primary.deployment},currentTime),/INCUMBENT_WITNESS_INVALID/);
  assert.throws(() => validateStageCleanupWitness(plan,{...witness,observedAt:f.timestamp(61)},currentTime),/INCUMBENT_WITNESS_INVALID/);
  const target = readStageCleanupTarget(f.directory,plan,permitSha256,'apply');
  assert.throws(() => readStageCleanupTarget(f.directory,{...plan,previousResumePermitSha256:sha256('wrong old permit')},permitSha256,'apply'),/CLEANUP_WINDOW_SCOPE_INVALID/);
  const route = f.write(`${releaseId}-promote.json`,{status:'REQUESTED'});
  assert.throws(() => readStageCleanupTarget(f.directory,plan,permitSha256,'apply'),/FOLLOW_ON_INTENT_EXISTS/);
  rmSync(route.file);
  preserveCleanupTarget(target.archive,target.originalBytes);
  const request: WindowRecord = {...open,action:'cleanup',status:'REQUESTED',leaseReference:cleanupLease.reference,requestedAt:f.timestamp(63),
    cleanup:{permitSha256,previousWindowSha256:plan.previousWindowSha256,lease:cleanupLease}};
  const resolved = await sendWindowChange(f.directory,request,cleanupLease.expiresAt,enabled => assert.equal(enabled,true),async () => true);
  assert.equal(resolved.status,'RESTORED');
  assert.deepEqual(readFileSync(target.archive),oldOpenBytes);
  assert.deepEqual(readFileSync(windowArchivePath(f.directory,releaseId)),archivedOriginal);
  assert.throws(() => readStageCleanupTarget(f.directory,plan,permitSha256,'apply'),/CLEANUP_ALREADY_CLOSED/);
  assert.equal(readStageCleanupTarget(f.directory,plan,permitSha256,'reconcile').current.status,'RESTORED');
});
