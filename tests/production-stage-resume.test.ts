import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {sha256, type EvidenceFile, type Journal, type Permit, type Provider} from '../server/production-host.ts';
import {assertNoIncompatibleStageResumeCheckpoints, readOriginalStagePair, readStageResumePermit, requireUnappliedWitness, requireStageResumeTerminal, requireStageResumeWindow, stageResumeCheckpointPrefix, validateStageResumeDatabase, type StageResumePermit} from '../server/production-stage-resume.ts';
import {releaseSelection} from '../server/release-issue-gate.ts';
import {preserveCleanupTarget, readStageCleanupTarget, readStageResumeCleanupPermit, validateStageCleanupWitness, type StageResumeCleanupPermit} from '../server/production-stage-resume-cleanup.ts';
import {assertActiveWindow, nativeOperationStem, readWindow, saveWindow, sendWindowChange, windowArchivePath, windowRetryOf, type WindowRecord} from '../server/production-window.ts';
import {childAction, pipelineSteps, requireResumeInput, requireResumeOpen, requireResumePipelineEntry, requiresChildRetry} from '../scripts/run-production-pipeline.ts';
import {nativeRosterDigest} from '../server/production-unapplied.ts';
import {nativeLanes, readNativePermit, type NativePermit} from '../server/production-native.ts';
import {prepareEditorHandoff, verifyEditorReadback} from '../server/production-native-editor.ts';
import {checkRoutedHistory, checkRoutedOpening, checkRoutedSnapshot, preserveRoutedHistory, requireRoutedFollowup, type ReopenPolicy} from '../server/production-routed-reopen.ts';
import {captureNativeEditorPacket} from '../scripts/operate-production-native.ts';
import {hostConfig} from '../scripts/operate-production-release.ts';

const provider: Provider = {project:'prj_fixture', projectName:'fixture', team:'test', teamId:'team_fixture', domain:'fixture.vercel.app',
  region:'sin1', databaseProject:'abcdefghijklmnopqrst', databasePooler:'aws-1-synthetic.pooler.supabase.com', scopeSha256:'a'.repeat(64)};
const slots = ['fallback', 'primary'] as const;
const pair = {primary:'1'.repeat(40), fallback:'2'.repeat(40)};
const staged = {primary:{deployment:'dpl_Primary',candidate:pair.primary}, fallback:{deployment:'dpl_Fallback', candidate:pair.fallback}};
const predecessor = {deployment:'dpl_Incumbent',candidate:'3'.repeat(40)};
const releaseId = 'a1b2c3d4';
const releaseCenter={version:'2.9.1',issueIds:[],actorId:'fixture-operator'};

function signer(keyId: string, operations: string[]) {
  const {publicKey,privateKey} = generateKeyPairSync('ed25519');
  const authority = {keyId, operations, publicKeyPem:publicKey.export({type:'spki',format:'pem'}).toString()};
  return {authority, seal(plan: object) {
    const payload = JSON.stringify(plan);
    return {keyId,payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
  }};
}

type SelectionOverrides=Partial<Record<'primary'|'fallback'|'resume',typeof releaseCenter>>;

function fixture(t: TestContext, baseEpoch=1, now=Date.now(), selections:SelectionOverrides={}) {
  const directory = mkdtempSync(join(tmpdir(),'smartkpi-resume-'));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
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
    oid:String(1001+i*3+j), eligible:true, activatedEpoch:null, passwordExpiresAt:timestamp(120),identitySha256:sha256(JSON.stringify([store,'postgres',slot+'_'+store]))})));
  const witness = {schema:'smartkpi.production-host-database-witness.v1',releaseId,databaseProject:provider.databaseProject,scopeSha256:provider.scopeSha256,
    database:'postgres',sessionUser:'postgres',effectiveUser:'pm_cutover_owner',activeDeployment:predecessor.deployment,phase:'open',epoch:baseEpoch,writers};
  const candidateRepo=selections.resume ? join(directory,'candidate') : directory;
  const verification = {candidateRepo,manifest:write('manifest.json',{}),bundle:write('bundle.json',{}),hostedCi:write('ci.json',{})};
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
    const permit: Permit & {releaseCenter:typeof releaseCenter} = {schema:'smartkpi.production-host-permit.v1',operation,releaseId,releaseCenter,provider,pair,predecessor,lease:oldLease,
      verification,databaseWitness:originalWitness,artifact:{directory,archiveSha256,inputSha256,packaging:write(slot+'-package.json',packaging),writers:slotWriters}};
    const envelope = oldSigner.seal({...permit,releaseCenter:selections[slot]??releaseCenter});
    const host = slot + '.vercel.app';
    const journal = write(`${releaseId}-${operation}.json`,{releaseId,project:provider.project,pair,predecessor,operation,permitSha256:sha256(envelope.payload),
      status:'STAGED_AND_BOUND',nonce:sha256('nonce-'+slot),leaseReference:oldLease.reference,leaseExpiresAt:oldLease.expiresAt,databaseEpoch:baseEpoch,
      releaseCenterSha256:releaseSelection(permit,releaseCenter.version).digest,
      requestedAt:timestamp(-23+i*2),verifiedAt:timestamp(-22+i*2),expiresAt:oldLease.expiresAt,archiveSha256,inputSha256,packaging,
      deployment:target.deployment,host,binding:{...target,host,archiveSha256,writers:slotWriters}});
    originalStages[slot] = {permit:write(slot+'-signed.json',envelope),journalSha256:journal.sha256};
  }
  const freshWitness = {...witness,operation:'stage-fallback',observedAt:timestamp(-1)};
  const plan: StageResumePermit = {schema:'smartkpi.production-stage-window-resume.v1',operation:'resume-stage-window',approvalReference:'fixture-approved-separate-lease',
    releaseId,provider,pair,predecessor,lease,verification,databaseWitness:write('new-witness.json',freshWitness),baseEpoch,staged,
    originalWindowSha256:archive.sha256,originalStages,...(selections.resume && {releaseCenter:selections.resume})};
  const envelope = resumeSigner.seal(plan);
  const authorize = () => readStageResumePermit(envelope,provider,authorities,now);
  const sources = () => readOriginalStagePair(directory,plan,authorize().permitSha256,authorities,read,now);
  return {directory,now,oldLease,lease,oldSigner,resumeSigner,authorities,plan,envelope,authorize,sources,read,write,timestamp,freshWitness,archive};
}

function expiredCloseFixture(t:TestContext, baseEpoch=1, now=Date.now(), selections?:SelectionOverrides) {
  const f=fixture(t,baseEpoch,now,selections);
  const {lease, plan:prior, freshWitness, timestamp, directory, write} = f;
  const operator = signer('old-operator',['resume-stage-window','native-close-primary','stage-fallback','assignment-window']);
  const observer = signer('old-observer',['native-sql-editor-observe']);
  const current = signer('new-operator',['resume-stage-window','resume-after-not-applied']);
  const authorities = [operator.authority,observer.authority];
  const {history,original} = f.sources();
  const roster = (slot: typeof slots[number] | 'predecessor') => ({
    ...(slot==='predecessor'?predecessor:staged[slot]),
    writers:freshWitness.writers.filter(row=>row.slot===(slot==='predecessor'?'primary':slot)).map(({store,oid},i)=>{
      const login=slot+'_'+store;
      return {store,oid:slot==='predecessor'?String(2001+i):oid,login,identitySha256:sha256(JSON.stringify([store,'postgres',login]))};
    }),
  });
  const close:NativePermit={schema:'smartkpi.production-native-permit.v1',operation:'native-close-primary',releaseId,provider,pair,
    ...{releaseCenter},lease,verification:prior.verification,operatorLogin:'postgres',baseEpoch,fenceEpoch:baseEpoch,writerValidThrough:timestamp(90),
    predecessor:roster('predecessor'),staged:{primary:roster('primary'),fallback:roster('fallback')}};
  const signedClose=operator.seal(close);
  const auth=readNativePermit(signedClose,provider,authorities,f.now);
  const {handoff,sql,readbackSql}=prepareEditorHandoff(auth,signedClose.keyId,'a'.repeat(64),f.now);
  const stem=releaseId+'-native-close-primary';
  const packet=stem+'-'+handoff.challenge.slice(0,24);
  writeFileSync(join(directory,packet+'.sql'),sql);
  writeFileSync(join(directory,packet+'-readback.sql'),readbackSql);
  const intent=write(stem+'-intent.json',handoff);
  const cohorts=Object.entries({predecessor:close.predecessor,...close.staged}).map(([name,cohort])=>{
    const active=name==='predecessor';
    return {name,registered:active?3:0,exact:active?3:0,epochs:active?[baseEpoch]:[],
      writers:cohort.writers.map(({store,oid,identitySha256})=>({slot:name,store,oid,identitySha256,deployment:cohort.deployment,
        activatedEpoch:active?baseEpoch:null,eligible:true,passwordExpiresAt:timestamp(120)}))};
  });
  const readback={schema:'smartkpi.native-sql-editor-readback.v1',releaseId,operation:close.operation,project:provider.project,
    databaseProject:provider.databaseProject,challenge:handoff.challenge,permitSha256:auth.permitSha256,observedAt:timestamp(6),
    database:'postgres',sessionUser:'postgres',effectiveUser:'pm_cutover_owner',phase:'open',epoch:baseEpoch,activeDeployment:predecessor.deployment,
    stateScopeSha256:provider.scopeSha256,cutoff:null,unresolvedAdmissions:0,unresolvedDispatches:0,
    lanes:nativeLanes.map(lane=>({lane,held:false})),cohorts};
  const observation={schema:'smartkpi.native-sql-editor-observation.v1',operation:'native-sql-editor-observe',source:'supabase-sql-editor',
    observedDatabaseProject:provider.databaseProject,readbackSqlSha256:handoff.readbackSqlSha256,sqlSha256:handoff.sqlSha256,readback};
  const resultName=packet+'-signed-readback.json';
  const result=write(resultName,observer.seal(observation));
  return {f,operator,observer,current,authorities,history,original,close,signedClose,observation,readback,packet,intent,resultName,result};
}

function unappliedFixture(t: TestContext) {
  const {f,operator,observer,current,authorities,history,original,close,signedClose,observation,readback,packet,intent,resultName,result}
    =expiredCloseFixture(t);
  const {lease, plan:prior, freshWitness, timestamp, directory, write} = f;
  const abort={...original.fallback.permit,lease,verification:prior.verification,assignmentWindow:['abort'],
    databaseWitness:write('abort-db.json',{...freshWitness,observedAt:timestamp(7)})};
  const archived:WindowRecord={releaseId,project:provider.project,pair,leaseReference:lease.reference,initial:predecessor,target:predecessor,
    action:'abort',status:'RESTORED',requestedAt:timestamp(8),observedAt:timestamp(61),resumedFrom:history};
  const priorName='production-assignment-window-'+releaseId+'-resumed.json';
  const windowSha256=write(priorName,archived).sha256;
  write(stageResumeCheckpointPrefix(prior)+'-resume-window.json',{round:releaseId,project:provider.project,step:'resume-window',
    status:'OPEN',resumePermitSha256:history.permitSha256});
  saveWindow(directory,archived);
  const proof={windowSha256,resumePermit:write('prior.json',operator.seal(prior)),closePermit:write('close.json',signedClose),
    abortPermit:write('abort.json',operator.seal(abort)),intentSha256:intent.sha256,signedReadbackSha256:result.sha256};
  const policy={releaseId,windowSha256,signedReadbackSha256:result.sha256,authorities};
  const witness={...freshWitness,observedAt:timestamp(63),cutoff:null,unresolvedAdmissions:0,unresolvedDispatches:0,
    lanes:nativeLanes.map(lane=>({lane,held:false})),writers:freshWitness.writers.map(w=>({...w,deployment:null}))};
  const plan:StageResumePermit={...prior,...{releaseCenter},lease:{...lease,reference:'new-exact-lease',startsAt:timestamp(62),expiresAt:timestamp(90)},
    approvalReference:'new-approval',databaseWitness:write('fresh.json',witness),afterNotApplied:proof};
  const now=Date.parse(timestamp(64));
  const authorize=()=>readStageResumePermit(current.seal(plan),provider,[current.authority],now);
  const sources=()=>readOriginalStagePair(directory,plan,authorize().permitSha256,f.authorities,f.read,now,policy);
  return {...f,prior,current,operator,observer,close,abort,archived,priorName,observation,readback,packet,intent,resultName,
    proof,policy,witness,plan,now,authorize,sources};
}

function firstCleanupFixture(t:TestContext, selections:SelectionOverrides={}) {
  const {f,operator,observer,history,close,signedClose,observation,readback,packet,intent,resultName,result}
    =expiredCloseFixture(t,20,Date.now()-63*60_000,{resume:releaseCenter,...selections});
  const {directory,timestamp,write,plan:resume}=f;
  const open:WindowRecord={releaseId,project:provider.project,pair,leaseReference:resume.lease.reference,initial:predecessor,
    target:predecessor,action:'resume',status:'OPEN',requestedAt:timestamp(-0.8),observedAt:timestamp(-0.5),resumedFrom:history};
  saveWindow(directory,open);
  const checkpoint=write(stageResumeCheckpointPrefix(resume)+'-resume-window.json',
    {round:releaseId,project:provider.project,step:'resume-window',status:'OPEN',resumePermitSha256:history.permitSha256});
  const lease={...f.lease,reference:'first-expiry-cleanup',startsAt:timestamp(61),expiresAt:timestamp(81)};
  const observedAt=timestamp(62);
  const witness={schema:'smartkpi.production-stage-resume-cleanup-witness.v1',operation:'cleanup-stage-resume',releaseId,
    databaseProject:provider.databaseProject,scopeSha256:provider.scopeSha256,database:'postgres',sessionUser:'postgres',
    effectiveUser:'pm_cutover_owner',phase:'open',epoch:resume.baseEpoch,activeDeployment:predecessor.deployment,cutoff:null,
    observedAt,nativeReadback:{...readback,observedAt},standbyBindings:0};
  const proof={resumePermit:write('first-resume.json',operator.seal(resume)),closePermit:write('first-close.json',signedClose),
    intentSha256:intent.sha256,signedReadbackSha256:result.sha256};
  const cleanup:StageResumeCleanupPermit={schema:'smartkpi.production-stage-resume-cleanup.v1',operation:'cleanup-stage-resume',
    approvalReference:'separate-single-cleanup',releaseId,provider,pair,predecessor,lease,baseEpoch:resume.baseEpoch,
    verification:resume.verification,databaseWitness:write('single-db.json',witness),previousResumeLease:resume.lease,
    previousResumePermitSha256:history.permitSha256,previousWindowSha256:sha256(readFileSync(join(directory,'production-assignment-window.json'))),
    firstUnappliedClose:proof};
  const issuer=signer('single-cleanup',['cleanup-stage-resume','cleanup-after-first-unapplied-close']);
  const now=Date.parse(timestamp(63));
  const authorize=()=>readStageResumeCleanupPermit(issuer.seal(cleanup),provider,[issuer.authority],now);
  const firstCloseCleanup={releaseId,baseEpoch:resume.baseEpoch,approvalReference:cleanup.approvalReference,
    permitSha256:sha256(JSON.stringify(cleanup)),checkpointSha256:checkpoint.sha256,rosterSha256:nativeRosterDigest(close),
    authorities:[{...operator.authority,operations:['resume-stage-window','native-close-primary']},observer.authority]};
  const context={issuer:issuer.authority,stageAuthorities:[f.oldSigner.authority],readEvidence:f.read,firstCloseCleanup};
  const target=(command:'apply'|'retry'|'reconcile'='apply')=>{
    const {plan,permitSha256}=authorize();
    return readStageCleanupTarget(directory,plan,permitSha256,command,undefined,context);
  };
  const request:WindowRecord={...open,action:'cleanup',status:'REQUESTED',leaseReference:lease.reference,
    requestedAt:timestamp(63),observedAt:undefined,cleanup:{permitSha256:firstCloseCleanup.permitSha256,
      previousWindowSha256:cleanup.previousWindowSha256,lease}};
  const repin=()=>{firstCloseCleanup.permitSha256=sha256(JSON.stringify(cleanup))};
  return {...f,operator,observer,close,resume,open,checkpoint,readback,packet,intent,resultName,observation,proof,
    cleanup,witness,issuer,now,authorize,firstCloseCleanup,context,target,request,repin};
}

test('one expired original close allows only a pinned cleanup with the same nine writers',async t=>{
  const f=firstCleanupFixture(t);
  const {directory,target,request,cleanup,now,witness}=f;
  const files=[f.archive.file,f.checkpoint.file,f.intent.file,f.proof.closePermit.file,f.proof.resumePermit.file,
    ...[f.resultName,f.packet+'.sql',f.packet+'-readback.sql'].map(name=>join(directory,name))];
  const before=files.map(file=>readFileSync(file));
  assert.throws(()=>f.sources(),/FOLLOW_ON_INTENT/);
  const start=target();
  assert.deepEqual(start.expectedReadback,f.readback);
  validateStageCleanupWitness(cleanup,witness,now,start.expectedReadback);
  preserveCleanupTarget(start.archive,start.originalBytes);
  saveWindow(directory,request);
  assert.deepEqual(target('retry').expectedReadback,f.readback);
  assert.deepEqual(target('reconcile').expectedReadback,f.readback);
  const calls:boolean[]=[];
  const result=await sendWindowChange(directory,request,cleanup.lease.expiresAt,enabled=>{
    calls.push(enabled);
    throw new Error('provider reply lost');
  },async()=>true);
  assert.deepEqual(calls,[true]);
  assert.equal(result.status,'RESTORED');
  const terminal=target('reconcile');
  assert.equal(terminal.current.action,'cleanup');
  assert.deepEqual(terminal.current.target,predecessor);
  assert.equal(terminal.current.resumedFrom?.afterNotApplied,undefined);
  assert.throws(()=>target('retry'),/REQUEST_MISMATCH/);
  assert.throws(()=>target(),/ALREADY_CLOSED/);
  assert.throws(()=>f.sources(),/FOLLOW_ON_INTENT/);
  assert.deepEqual(files.map(file=>readFileSync(file)),before);
});

test('single cleanup needs its own issuer, exact signed plan, PM decision and an expired resume',t=>{
  const f=firstCleanupFixture(t);
  const {cleanup,issuer,now,context,firstCloseCleanup:pins}=f;
  const {plan,permitSha256}=f.authorize();
  const inspect=()=>readStageCleanupTarget(f.directory,plan,permitSha256,'apply',undefined,context);
  assert.throws(()=>readStageCleanupTarget(f.directory,plan,permitSha256,'apply'),/FIRST_CLEANUP_PINS/);
  for (const roles of [['cleanup-stage-resume'],['cleanup-stage-resume','cleanup-after-unapplied-close'],
    [...issuer.authority.operations,'promote'],[...issuer.authority.operations,'assignment-window']]) {
    const other=signer('other',roles);
    assert.throws(()=>readStageResumeCleanupPermit(other.seal(cleanup),provider,[other.authority],now),/CLEANUP_ONLY_AUTHORITY/);
  }
  for (const edit of [{firstUnappliedClose:undefined},{unappliedClose:f.proof},{assignmentWindow:['abort']},{releaseCenter}]) {
    assert.throws(()=>readStageResumeCleanupPermit(issuer.seal({...cleanup,...edit}),provider,[issuer.authority],now),/CLEANUP_ONLY_AUTHORITY/);
  }
  assert.throws(()=>readStageResumeCleanupPermit(issuer.seal(cleanup),provider,[issuer.authority,f.operator.authority],now),/INDEPENDENT_ISSUER/);
  assert.throws(()=>readStageResumeCleanupPermit(issuer.seal(cleanup),provider,[issuer.authority],Date.parse(cleanup.lease.expiresAt)),/SCOPED_LEASE/);
  for(const key of [f.oldSigner.authority,f.operator.authority,f.observer.authority]){
    context.issuer={...issuer.authority,publicKeyPem:key.publicKeyPem};
    assert.throws(inspect,/INDEPENDENT_ISSUER/);
  }
  context.issuer=issuer.authority;
  for(const key of ['permitSha256','checkpointSha256','rosterSha256','releaseId','approvalReference'] as const){
    const original=pins[key];
    pins[key]='d'.repeat(64);
    assert.throws(inspect,/FIRST_CLEANUP_PINS|UNAPPLIED_HISTORY_CHANGED|UNAPPLIED_SCOPE_MISMATCH/);
    pins[key]=original;
  }
  cleanup.lease.reference='different-lease';
  assert.throws(()=>f.target(),/FIRST_CLEANUP_PINS/);
  cleanup.lease.startsAt=f.timestamp(59);
  f.repin();
  assert.throws(()=>f.target(),/FIRST_CLEANUP_PINS/);
  cleanup.lease.startsAt=f.timestamp(61);
  cleanup.lease.expiresAt=f.timestamp(92);
  assert.throws(()=>f.authorize(),/LEASE_INVALID/);
});

test('a single cleanup cannot reuse the original decision or give signing scope to a historical observer',t=>{
  const f=firstCleanupFixture(t);
  const pins=f.firstCloseCleanup;
  pins.authorities[1]={...f.observer.authority,operations:['native-sql-editor-observe','native-close-primary']};
  assert.throws(()=>f.target(),/FIRST_CLEANUP_AUTHORITIES/);
  pins.authorities[1]=f.observer.authority;
  f.cleanup.approvalReference=pins.approvalReference=f.resume.approvalReference;
  f.repin();
  assert.throws(()=>f.target(),/FIRST_CLEANUP_APPROVAL/);
});

test('the single cleanup profile is exclusive to one cleanup-only signer',t=>{
  const f=firstCleanupFixture(t);
  const saved=process.env.SMARTKPI_PRODUCTION_HOST_FILE;
  const config={schema:'smartkpi.production-host.v1',provider,authorities:[f.issuer.authority],
    firstCloseCleanup:f.firstCloseCleanup,stageHistoryAuthorities:f.context.stageAuthorities,
    packagingWorkflow:'.github/workflows/fixture.yml',vercelEntrySha256:sha256('entry'),vercelPackageSha256:sha256('package')};
  function loadProfile(change:object){
    process.env.SMARTKPI_PRODUCTION_HOST_FILE=f.write('fixture-host.json',{...config,...change}).file;
    return hostConfig();
  }
  try {
    assert.deepEqual(loadProfile({}).firstCloseCleanup,f.firstCloseCleanup);
    for(const change of [{firstCloseCleanup:undefined},{routedReopen:{}},{unappliedHistory:{}},
      {authorities:[f.issuer.authority,f.operator.authority]},{authorities:[f.operator.authority]}]){
      assert.throws(()=>loadProfile(change),/FIRST_CLEANUP_PROFILE/);
    }
  } finally {
    if(saved===undefined)delete process.env.SMARTKPI_PRODUCTION_HOST_FILE;
    else process.env.SMARTKPI_PRODUCTION_HOST_FILE=saved;
  }
});

test('single cleanup CLI restores only Auto-assign and reconciles a lost reply without sending twice',t=>{
  const f=firstCleanupFixture(t);
  const {directory,write}=f;
  const bin=join(directory,'dist');
  mkdirSync(bin);
  mkdirSync(f.cleanup.verification.candidateRepo);
  const entry=join(bin,'vc.js');
  const requests=join(directory,'requests.log');
  const settings=join(directory,'settings.json');
  const probe=join(directory,'health.mjs');
  const sentinel=join(directory,'simulation.txt');
  writeFileSync(sentinel,'simulated service only');
  writeFileSync(requests,'');
  const metadata=write('package.json',{version:'0.0.1',type:'module'});
  const inventory=slots.map(slot=>({uid:staged[slot].deployment,projectId:provider.project,readyState:'READY',
    createdAt:Date.parse(f.timestamp(-20)),meta:{smartkpiObservation:sha256('nonce-'+slot)}}));
  const details=slots.map((slot,i)=>({...inventory[i],id:staged[slot].deployment,url:slot+'.vercel.app',
    target:'production',regions:[provider.region],meta:{...inventory[i].meta,smartkpiPairSlot:slot,
      smartkpiCandidate:pair[slot],smartkpiArchiveSha256:sha256('archive-'+slot),
      smartkpiNormalizedInputSha256:sha256('input-'+slot),smartkpiPackagingRun:String(12+i),smartkpiPackagingArtifact:String(42+i)}}));
  const project={id:provider.project,name:provider.projectName,accountId:provider.teamId,link:null,
    autoAssignCustomDomains:false,ssoProtection:{deploymentType:'all_except_custom_domains'}};
  const live={id:predecessor.deployment,projectId:provider.project,target:'production',readyState:'READY',
    url:'fixture-live.vercel.app',meta:{smartkpiCandidate:predecessor.candidate}};
  const alias={alias:provider.domain,projectId:provider.project,deploymentId:predecessor.deployment};
  writeFileSync(probe,`
    globalThis.fetch=async(url,init)=>{
      if(init.method!=='GET'||!['https://fixture.vercel.app/api/health','https://fixture.vercel.app/api/ready'].includes(url))
        throw Error('unexpected probe');
      return Response.json({ok:true,mode:'google'});
    };`);
  writeFileSync(entry,`
    import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
    if(readFileSync('simulation.txt','utf8')!=='simulated service only')process.exit(2);
    const cfg=JSON.parse(readFileSync('settings.json','utf8'));
    const [cmd,resource,...args]=process.argv.slice(2);
    const path=resource.split('?')[0];
    if(cmd==='promote'&&resource==='status')console.log('No deployment promotion in progress');
    else if(cmd!=='api')process.exit(3);
    else if(args.includes('--method')){
      const body=readFileSync(0,'utf8');
      appendFileSync('requests.log',JSON.stringify([path,args[1],JSON.parse(body)])+'\\n');
      if(path!=='/v9/projects/prj_fixture'||args[1]!=='PATCH'||body!==JSON.stringify({autoAssignCustomDomains:true}))process.exit(4);
      cfg.project.autoAssignCustomDomains=true;
      writeFileSync('settings.json',JSON.stringify(cfg));
      process.exit(1);
    }else{
      const answer={'/v9/projects/prj_fixture':cfg.project,'/v6/deployments':{deployments:cfg.inventory,pagination:{next:null}},
        '/v4/aliases/fixture.vercel.app':cfg.alias,'/v13/deployments/dpl_Incumbent':cfg.live}[path]??
        cfg.details.find(item=>path==='/v13/deployments/'+item.id);
      if(answer?.meta?.smartkpiPairSlot){
        appendFileSync('stage-reads.log',answer.meta.smartkpiPairSlot+':'+cfg.project.autoAssignCustomDomains+'\\n');
      }
      if(!answer)process.exit(5);
      console.log(JSON.stringify(answer));
    }`);
  const host=write('simulated-host.json',{schema:'smartkpi.production-host.v1',provider,authorities:[f.issuer.authority],
    firstCloseCleanup:f.firstCloseCleanup,stageHistoryAuthorities:f.context.stageAuthorities,stateDirectory:directory,
    packagingWorkflow:'.github/workflows/fixture.yml',vercelPackageDirectory:directory,
    vercelEntrySha256:sha256(readFileSync(entry)),vercelPackageSha256:metadata.sha256});
  const permit=write('simulated-cleanup.json',f.issuer.seal(f.cleanup));
  function run(operation:string,expectedStatus:number){
    const child=spawnSync(process.execPath,['--experimental-strip-types','--import',pathToFileURL(probe).href,
      'scripts/operate-production-stage-resume-cleanup.ts',operation,permit.file],
    {encoding:'utf8',timeout:90_000,windowsHide:true,
      env:{NODE_ENV:'test',SystemRoot:process.env.SystemRoot,SMARTKPI_PRODUCTION_HOST_FILE:host.file}});
    assert.equal(child.status,expectedStatus,child.stderr.slice(0,300));
    const message=(expectedStatus?child.stderr:child.stdout).split(/\r?\n/).find(line=>line.startsWith('{'));
    assert.ok(message);
    return JSON.parse(message);
  }
  write('settings.json',{project,inventory:inventory.slice(1),alias,live,details});
  assert.match(run('apply',1).code,/PROVIDER_STAGE_INVENTORY_MISMATCH/);
  write('settings.json',{project,inventory:[{...inventory[0],readyState:'ERROR'},inventory[1]],alias,live,details});
  assert.match(run('apply',1).code,/PROVIDER_STAGE_INVENTORY_MISMATCH/);
  write('settings.json',{project,inventory,alias,live,details:[details[0],{...details[1],
    meta:{...details[1].meta,smartkpiArchiveSha256:sha256('unrelated')}}]});
  assert.match(run('apply',1).code,/PROVIDER_STAGE_IDENTITY_INVALID/);
  assert.equal(readFileSync(requests,'utf8'),'');
  assert.equal(readWindow(directory)?.status,'OPEN');
  writeFileSync(join(directory,'stage-reads.log'),'');
  write('settings.json',{project,inventory,alias,live,details});
  assert.equal(run('apply',0).status,'RESTORED');
  const checked=readFileSync(join(directory,'stage-reads.log'),'utf8').split('\n');
  for(const slot of slots)for(const on of [true,false])assert.ok(checked.includes(slot+':'+on));
  assert.equal(run('reconcile',0).status,'RESTORED');
  assert.deepEqual(JSON.parse(readFileSync(requests,'utf8')),['/v9/projects/prj_fixture','PATCH',{autoAssignCustomDomains:true}]);
  const final=JSON.parse(readFileSync(settings,'utf8'));
  assert.deepEqual(final,{project:{...project,autoAssignCustomDomains:true},inventory,alias,live,details});
  assert.deepEqual(readWindow(directory)?.target,predecessor);
});

test('single cleanup verifies release selection on each signed Stage and resume permit',t=>{
  for(const slot of [...slots,'resume'] as const){
    const f=firstCleanupFixture(t,{[slot]:{...releaseCenter,actorId:'other-operator'}});
    assert.throws(()=>f.target(),/FIRST_CLEANUP_SELECTION/);
  }
});

test('the first cleanup rejects changed native or Stage evidence even when its file is re-pinned',t=>{
  const f=firstCleanupFixture(t);
  const {proof,observation,observer,readback,write,repin}=f;
  const replace=(changes:object)=>{
    proof.signedReadbackSha256=write(f.resultName,observer.seal({...observation,readback:{...readback,...changes}})).sha256;
    repin();
  };
  for(const changes of [{observedAt:f.timestamp(4)},{observedAt:f.timestamp(60)},{epoch:21},{phase:'closed'},
    {activeDeployment:staged.primary.deployment},{cutoff:{epoch:20}},{unresolvedAdmissions:1},{unresolvedDispatches:1},
    {lanes:readback.lanes.map((lane,i)=>i===0?{...lane,held:true}:lane)}]){
    replace(changes);
    assert.throws(()=>f.target(),/PRODUCTION_(NATIVE|HOST)_/);
  }
  for(const group of readback.cohorts) {
    for (const writer of group.writers) {
      const oid=writer.oid;
      writer.oid='90001';
      replace({});
      assert.throws(()=>f.target(),/REGISTRY_IDENTITY|UNAPPLIED_WRITERS/);
      writer.oid=oid;
    }
    const eligible=group.writers[0].eligible;
    group.writers[0].eligible=false;
    replace({});
    assert.throws(()=>f.target(),/UNAPPLIED_EXPIRED_CLOSE|UNAPPLIED_WRITERS/);
    group.writers[0].eligible=eligible;
  }
  const signed=observer.seal(observation);
  proof.signedReadbackSha256=write(f.resultName,{...signed,payload:signed.payload+' '}).sha256;
  repin();
  assert.throws(()=>f.target(),/SIGNATURE_INVALID/);
  replace({});
  const stageName=f.resume.originalStages.fallback.permit.file;
  writeFileSync(stageName,'{}');
  assert.throws(()=>f.target(),assert.AssertionError);
});

test('the first cleanup rechecks the ninth writer, idle state, bindings and current lease against the fresh witness',t=>{
  const f=firstCleanupFixture(t);
  const {expectedReadback,expectedStages}=f.target();
  assert.deepEqual(expectedStages.map(({deployment,nonce})=>({deployment,nonce})),slots.map(slot=>({deployment:staged[slot].deployment,nonce:sha256('nonce-'+slot)})));
  const check=(w:unknown,at=f.now)=>validateStageCleanupWitness(f.cleanup,w,at,expectedReadback);
  check(f.witness);
  assert.throws(()=>check({...f.witness,standbyBindings:1}),/FRESH_ROSTER/);
  assert.throws(()=>check({...f.witness,cutoff:{epoch:20}}),/INCUMBENT_WITNESS/);
  assert.throws(()=>check(f.witness,Date.parse(f.timestamp(68))),/INCUMBENT_WITNESS/);
  for(const change of [{unresolvedDispatches:1},{unresolvedAdmissions:1},{phase:'closed'},{cutoff:{epoch:20}},
    {epoch:21},{lanes:[]},{cohorts:[]},{observedAt:f.timestamp(61)}]) {
    assert.throws(()=>check({...f.witness,nativeReadback:{...f.witness.nativeReadback,...change}}),/FRESH_ROSTER/);
  }
  for(let i=0;i<9;i++){
    const copy=structuredClone(f.witness);
    copy.nativeReadback.cohorts[Math.floor(i/3)].writers[i%3].oid='99001';
    assert.throws(()=>check(copy),/FRESH_ROSTER/);
  }
  const expired=f.cleanup.lease.expiresAt;
  assert.throws(()=>check({...f.witness,observedAt:expired,nativeReadback:{...f.witness.nativeReadback,observedAt:expired}},
    Date.parse(expired)),/FRESH_ROSTER/);
});

test('first cleanup refuses dispatch when its fresh witness expires during the journal save',async t=>{
  const f=firstCleanupFixture(t);
  const start=f.target();
  const until=validateStageCleanupWitness(f.cleanup,f.witness,f.now,start.expectedReadback);
  assert.equal(until,f.timestamp(67));
  const shorter={...f.cleanup,lease:{...f.cleanup.lease,expiresAt:f.timestamp(64)}};
  assert.equal(validateStageCleanupWitness(shorter,f.witness,f.now,start.expectedReadback),f.timestamp(64));
  preserveCleanupTarget(start.archive,start.originalBytes);
  const calls:boolean[]=[];
  const end=Date.parse(until);
  let reads=0;
  const clock=t.mock.method(Date,'now',()=>++reads===1 ? end-1 : end);
  try {
    await assert.rejects(sendWindowChange(f.directory,f.request,until,enabled=>{calls.push(enabled)},async()=>true),
      /LEASE_EXPIRED_BEFORE_ASSIGNMENT/);
  } finally {clock.mock.restore();}
  assert.deepEqual(calls,[]);
  assert.equal(readWindow(f.directory)?.status,'REQUESTED');
});

test('extra close attempts, recovery state, unexpected checkpoints or routing block every first cleanup command',t=>{
  const f=firstCleanupFixture(t);
  const start=f.target();
  for(const name of [releaseId+'-native-close-primary-intent.json.before-retry',releaseId+'-native-close-primary.json',
    releaseId+'-after-not-applied-native-close-primary-intent.json',releaseId+'-routed-reopen.json',
    releaseId+'-stage-retirement.json',
    releaseId+'-recover-native-reopen-primary-intent.json',releaseId+'-recover-prior-window.json',releaseId+'-recover-prior-route.json',
    releaseId+'-pipeline-other.json',releaseId+'-pipeline-resumed-'+sha256('other')+'-resume-window.json',
    releaseId+'-promote.json',releaseId+'-rollback.json','production-assignment-window-'+releaseId+'-resumed-after-not-applied.json']){
    saveWindow(f.directory,f.open);
    const extra=f.write(name,{});
    assert.throws(()=>f.target(),/FOLLOW_ON_INTENT|INCOMPATIBLE_CHECKPOINT/);
    preserveCleanupTarget(start.archive,start.originalBytes);
    saveWindow(f.directory,f.request);
    for(const mode of ['retry','reconcile'] as const)assert.throws(()=>f.target(mode),/FOLLOW_ON_INTENT|INCOMPATIBLE_CHECKPOINT/);
    rmSync(extra.file);
  }
  assert.deepEqual(f.target('reconcile').expectedReadback,f.readback);
  writeFileSync(join(f.directory,f.packet+'.sql'),'changed fixture');
  assert.throws(()=>f.target('reconcile'),/UNAPPLIED_HISTORY_CHANGED/);
});

test('first cleanup refuses a nonregular archive or an unrelated earlier cleanup request',t=>{
  const f=firstCleanupFixture(t);
  const start=f.target();
  const earlier=f.write('production-assignment-window-'+releaseId+'-before-cleanup-'+sha256('other')+'.json',f.open);
  assert.throws(()=>f.target(),/FIRST_CLEANUP_HISTORY/);
  rmSync(earlier.file);
  mkdirSync(start.archive);
  assert.throws(()=>f.target(),/FIRST_CLEANUP_HISTORY/);
});

test('only a matching first cleanup can reconcile after expiry and cannot repeat a retry',t=>{
  const f=firstCleanupFixture(t);
  const start=f.target();
  preserveCleanupTarget(start.archive,start.originalBytes);
  saveWindow(f.directory,f.request);
  const {plan,permitSha256}=readStageResumeCleanupPermit(f.issuer.seal(f.cleanup),provider,[f.issuer.authority],Date.parse(f.timestamp(86)),true);
  assert.equal(readStageCleanupTarget(f.directory,plan,permitSha256,'reconcile',undefined,f.context).current.status,'REQUESTED');
  const retried={...f.request,retryOf:windowRetryOf(f.request)};
  saveWindow(f.directory,retried);
  assert.throws(()=>windowRetryOf(f.target('retry').current),/RETRY_ALREADY_USED/);
  writeFileSync(start.archive,'{}');
  assert.throws(()=>f.target('reconcile'),/CLEANUP_WINDOW_CHANGED/);
});

function routedFixture(t:TestContext,reuseApproval=false) {
  const f=fixture(t);
  const {write,read,timestamp,directory,freshWitness}=f;
  const old=signer('old',['resume-stage-window','native-close-primary','native-reopen-primary','promote']);
  const reader=signer('reader',['native-sql-editor-observe']);
  const next=signer('new',['native-reopen-primary','recover-routed-primary','promote','assignment-window']);
  const fresh=signer('fresh',['native-sql-editor-observe']);
  const prior=[old.authority,reader.authority],authorities=[next.authority,fresh.authority];
  const approvalReference='sha256:'+sha256('separate business approval');
  const resume={...f.plan,releaseCenter,...(reuseApproval&&{approvalReference})};
  const signedResume=old.seal(resume);
  const resumePermitSha256=sha256(signedResume.payload);
  const history={...f.sources().history,permitSha256:resumePermitSha256};
  const active:WindowRecord={releaseId,project:provider.project,pair,leaseReference:f.lease.reference,initial:predecessor,target:predecessor,
    action:'resume',status:'OPEN',requestedAt:timestamp(-0.5),observedAt:timestamp(0),resumedFrom:history};
  const window=write('production-assignment-window.json',active);
  const checkpoints=stageResumeCheckpointPrefix(resume);
  const point=(step:string,status:string,extra={})=>write(checkpoints+'-'+step+'.json',
    {round:releaseId,project:provider.project,step,status,resumePermitSha256,...extra});
  point('resume-window','OPEN');
  const roster=(slot:typeof slots[number]|'predecessor')=>({
    ...(slot==='predecessor'?predecessor:staged[slot]),
    writers:freshWitness.writers.filter(row=>row.slot===(slot==='predecessor'?'primary':slot)).map(({store,oid},i)=>{
      const login=slot+'_'+store;
      return {store,oid:slot==='predecessor'?String(2001+i):oid,login,identitySha256:sha256(JSON.stringify([store,'postgres',login]))};
    }),
  });
  const close={schema:'smartkpi.production-native-permit.v1',operation:'native-close-primary',releaseId,provider,pair,releaseCenter,
    lease:f.lease,verification:f.plan.verification,operatorLogin:'postgres',baseEpoch:1,fenceEpoch:1,writerValidThrough:timestamp(90),
    predecessor:roster('predecessor'),staged:{primary:roster('primary'),fallback:roster('fallback')}} as const;
  const reopen={...close,operation:'native-reopen-primary'} as const;
  const cutoff={epoch:1,highWater:32,closedAt:timestamp(1.2)};
  const wall=(plan:NativePermit,key:string,created:number,observed:number,suffix='')=>{
    const signed=old.seal(plan),auth=readNativePermit(signed,provider,prior,f.now);
    const {handoff,sql,readbackSql}=prepareEditorHandoff(auth,old.authority.keyId,sha256(key),Date.parse(timestamp(created)));
    const stem=releaseId+'-'+plan.operation;
    const packet=stem+'-'+handoff.challenge.slice(0,24);
    writeFileSync(join(directory,packet+'.sql'),sql);
    writeFileSync(join(directory,packet+'-readback.sql'),readbackSql);
    write(stem+'-intent.json'+suffix,handoff);
    const cohorts=Object.entries({predecessor:plan.predecessor,...plan.staged}).map(([name,group])=>{
      const activatedEpoch=name==='predecessor'?1:null;
      return {name,registered:3,exact:3,epochs:[activatedEpoch],
        writers:group.writers.map(({store,oid,identitySha256})=>({slot:name,store,oid,identitySha256,deployment:group.deployment,
          activatedEpoch,eligible:true,passwordExpiresAt:timestamp(120)}))};
    });
    const readback={schema:'smartkpi.native-sql-editor-readback.v1',releaseId,operation:plan.operation,project:provider.project,
      databaseProject:provider.databaseProject,challenge:handoff.challenge,permitSha256:auth.permitSha256,observedAt:timestamp(observed),
      database:'postgres',sessionUser:'postgres',effectiveUser:'pm_cutover_owner',phase:'closed',epoch:1,activeDeployment:null,
      stateScopeSha256:null,cutoff,unresolvedAdmissions:0,unresolvedDispatches:0,lanes:nativeLanes.map(lane=>({lane,held:false})),cohorts};
    const observation={schema:'smartkpi.native-sql-editor-observation.v1',operation:'native-sql-editor-observe',source:'supabase-sql-editor',
      observedDatabaseProject:provider.databaseProject,readbackSqlSha256:handoff.readbackSqlSha256,sqlSha256:handoff.sqlSha256,readback};
    const response=reader.seal(observation);
    const receipt=write(packet+'-signed-readback.json',response);
    return {signed,handoff,receipt,observation,result:verifyEditorReadback(auth,handoff,response,prior,Date.parse(timestamp(observed)))};
  };
  const closed=wall(close,'cut',1,2);
  assert.equal(closed.result.status,'VERIFIED');
  const witness=closed.result.witness;
  const bytes=JSON.stringify(witness)+'\n',digest=sha256(bytes);
  const file=join(directory,releaseId+'-native-close-primary-witness-'+Date.parse(witness.observedAt)+'-'+digest.slice(0,16)+'.json');
  writeFileSync(file,bytes);
  point('close-primary','VERIFIED',{nativeEvidence:{witness:file,sha256:digest,phase:'closed',epoch:1,cutoff}});
  const route={schema:'smartkpi.production-host-permit.v1',operation:'promote',releaseId,provider,pair,lease:f.lease,verification:f.plan.verification,
    predecessor,staged,releaseCenter,databaseWitness:{file,sha256:digest}} as const;
  const signedRoute=old.seal(route);
  const journal={releaseId,operation:'promote',permitSha256:sha256(signedRoute.payload),project:provider.project,pair,predecessor,
    releaseCenterSha256:releaseSelection(route,releaseCenter.version).digest,leaseReference:f.lease.reference,leaseExpiresAt:f.lease.expiresAt,
    deployment:staged.primary.deployment,requestedAt:timestamp(3),verifiedAt:timestamp(4),databaseEpoch:1,status:'ROUTE_VERIFIED'};
  write(releaseId+'-promote.json',journal);
  point('route-primary','ROUTE_VERIFIED');
  const first=wall(reopen,'first',5,11,'.before-retry'),retry=wall(reopen,'retry',12,18);
  const lease={...f.lease,reference:'separate-reopen',startsAt:timestamp(61),expiresAt:timestamp(95)};
  const historyPins={windowSha256:window.sha256,routeSha256:sha256(JSON.stringify(journal)),from:f.lease.startsAt,
    resume:write('old-resume.json',signedResume),close:write('old-close.json',closed.signed),
    route:write('old-route.json',signedRoute),reopen:write('old-reopen.json',first.signed),
    closedSha256:closed.receipt.sha256,firstSha256:first.receipt.sha256,secondSha256:retry.receipt.sha256};
  const freshClose=write('fresh-close.json',fresh.seal({...closed.observation,readback:{...closed.observation.readback,observedAt:timestamp(62)}}));
  const recovery={...reopen,lease,writerValidThrough:timestamp(110),
    routedReopen:{cutoff,approvalReference,historySha256:sha256(JSON.stringify(historyPins)),freshClose}};
  const signed=next.seal(recovery);
  const policy:ReopenPolicy={releaseId,lease,approvalReference,history:historyPins,authorities:prior,permit:write('recovery.json',signed)};
  const now=Date.parse(timestamp(63));
  const check=(at=now)=>checkRoutedHistory(directory,provider,policy,authorities,[f.oldSigner.authority],read,'issue',at);
  return {...f,signed,policy,recovery,check,active,cutoff,first,closed,retry,journal,now,reader,fresh,next,authorities,route};
}

test('recover only the already routed Primary, retaining the prior cutoff and two independent expiry observations',t=>{
  const f=routedFixture(t);
  const verified=f.check();
  const {sql,handoff}=prepareEditorHandoff(verified.auth,f.signed.keyId,sha256('new command'),f.now);
  assert.ok(sql.includes(JSON.stringify(f.cutoff)) && sql.includes(f.timestamp(68)));
  assert.equal(sql.match(/perform pm_cutover\.reopen\(/g)?.length,1);
  assert.ok(!sql.includes('register_writer(') && !sql.includes('close_generation('));
  assert.equal(handoff.expiresAt,f.timestamp(68));
  const live={canonical:staged.primary,observedAt:f.timestamp(63),healthy:true};
  checkRoutedSnapshot(verified,live,f.now);
  for(const bad of [{...live,canonical:staged.fallback},{...live,healthy:false},{...live,observedAt:f.timestamp(60)}])
    assert.throws(()=>checkRoutedSnapshot(verified,bad,f.now));
  assert.throws(()=>f.check(Date.parse(f.timestamp(68))));
});

function recoverPacket(t:TestContext) {
  const f=routedFixture(t);
  const ctx=f.check();
  const {directory,write,timestamp}=f;
  const packet=prepareEditorHandoff(ctx.auth,ctx.keyId,sha256('one new packet'),f.now);
  preserveRoutedHistory(directory,ctx);
  const paths=captureNativeEditorPacket(directory,ctx.stem,join(directory,ctx.stem+'-intent.json'),packet,false);
  const prior=f.retry.observation;
  const row={...prior.readback,observedAt:timestamp(64),permitSha256:ctx.auth.permitSha256,challenge:paths.challenge,
    activeDeployment:staged.primary.deployment,stateScopeSha256:provider.scopeSha256,phase:'open',epoch:2,
    cohorts:prior.readback.cohorts.map(c=>c.name!=='primary'?c:{...c,epochs:[2],
      writers:c.writers.map(w=>({...w,activatedEpoch:2}))})};
  const observe=(readback:unknown)=>f.fresh.seal({...prior,sqlSha256:paths.sqlSha256,readbackSqlSha256:paths.readbackSqlSha256,readback});
  const record=(readback:unknown)=>write(ctx.stem+'-'+paths.challenge.slice(0,24)+'-signed-readback.json',observe(readback));
  record(row);
  const now=Date.parse(timestamp(65));
  const inspect=(phase:'reconcile'|'verify'|'restore')=>checkRoutedHistory(directory,provider,f.policy,f.authorities,
    [f.oldSigner.authority],f.read,phase,now);
  return {...f,ctx,paths,row,observe,record,now,inspect};
}

test('routed recovery preserves both journals, issues once and verifies the exact new Primary and fresh restoration',t=>{
  const f=recoverPacket(t);
  const {directory,ctx,authorities,now,inspect,row,observe,timestamp}=f;
  assert.throws(()=>f.check(),/COMPETING_INTENT/);
  assert.throws(()=>preserveRoutedHistory(directory,ctx),/EEXIST/);
  const witness=checkRoutedOpening(directory,inspect('reconcile'),authorities,now);
  assert.equal(witness.epoch,2);
  assert.deepEqual(witness.cutoff,f.cutoff);
  const followup={...f.route,lease:f.policy.lease,databaseWitness:f.write('open.json',witness)};
  requireRoutedFollowup(inspect('verify'),followup);
  assert.throws(()=>requireRoutedFollowup(ctx,{...followup,operation:'rollback'}));
  assert.throws(()=>requireRoutedFollowup(ctx,{...followup,lease:f.lease}));
  assert.throws(()=>requireRoutedFollowup(ctx,{...followup,staged:{...staged,primary:staged.fallback}}));
  assert.throws(()=>inspect('restore'));
  f.write(releaseId+'-promote.json',{...f.journal,status:'PRODUCTION_VERIFIED'});
  assert.throws(()=>inspect('verify'));
  const later=Date.parse(timestamp(74));
  assert.throws(()=>checkRoutedOpening(directory,ctx,authorities,later));
  const refresh=observe({...row,observedAt:timestamp(73)});
  const fresh=checkRoutedOpening(directory,inspect('restore'),authorities,later,refresh);
  assert.deepEqual(fresh,{...witness,observedAt:timestamp(73)});
  assert.throws(()=>checkRoutedOpening(directory,ctx,authorities,later,observe({...row,observedAt:timestamp(73),epoch:3})));
  f.write(ctx.stem+'-intent.json.before-retry',f.retry.handoff);
  assert.throws(()=>inspect('restore'),/COMPETING_INTENT/);
});

test('routed recovery refuses changed cutoff, identities, eligibility, held effects and unverified opening',t=>{
  const f=recoverPacket(t);
  const {directory,ctx,authorities,row,record,now}=f;
  const read=()=>checkRoutedOpening(directory,ctx,authorities,now);
  for(const changes of [{epoch:1},{phase:'closed'},{activeDeployment:staged.fallback.deployment},
    {cutoff:{...f.cutoff,highWater:33}},{unresolvedAdmissions:1},{unresolvedDispatches:1},
    {lanes:row.lanes.map(l=>({...l,held:true}))},{permitSha256:sha256('other')},{challenge:sha256('prior')}]) {
    record({...row,...changes});
    assert.throws(read);
  }
  for(const [i] of row.cohorts.entries()){
    for(const change of [{eligible:false},{oid:'1111'},{passwordExpiresAt:f.timestamp(90)}]){
      const copy=structuredClone(row);
      Object.assign(copy.cohorts[i].writers[0],change);
      record(copy);
      assert.throws(read);
    }
  }
  record(row);
  assert.doesNotThrow(read);
  writeFileSync(f.paths.sql,'changed');
  assert.throws(read);
});

test('routed history rejects altered approval, overlapping authority, competing operation, expired lease or missing proof',t=>{
  const reused=routedFixture(t,true);
  assert.throws(()=>reused.check(),/ROUTED_RECOVERY_MISMATCH/);
  const f=routedFixture(t);
  const {policy,authorities,now,read,directory,oldSigner}=f;
  const check=(settings=policy,keys=authorities)=>checkRoutedHistory(directory,provider,settings,keys,[oldSigner.authority],read,'issue',now);
  assert.throws(()=>check({...policy,approvalReference:'sha256:'+sha256('different')}));
  assert.throws(()=>check({...policy,lease:f.lease}));
  assert.throws(()=>check(policy,[...authorities,oldSigner.authority]));
  assert.throws(()=>check(policy,[{...authorities[0],operations:[...authorities[0].operations,'rollback']},authorities[1]]));
  assert.throws(()=>check(policy,[authorities[0],{...authorities[1],publicKeyPem:f.reader.authority.publicKeyPem.replaceAll('\n','\r\n')}]));
  assert.throws(()=>f.check(Date.parse(policy.lease.expiresAt)));
  for(const name of [releaseId+'-rollback.json',releaseId+'-native-close-fallback-intent.json',releaseId+'-pipeline-other.json']){
    const conflict=f.write(name,{});
    assert.throws(()=>check());
    rmSync(conflict.file);
  }
  for(const path of [f.first.receipt.file,f.retry.receipt.file,f.closed.receipt.file,policy.history.route.file,policy.history.close.file,
    f.recovery.routedReopen.freshClose.file,join(directory,releaseId+'-promote.json'),join(directory,'production-assignment-window.json')]){
    const backup=readFileSync(path);
    writeFileSync(path,'{}');
    assert.throws(()=>check());
    writeFileSync(path,backup);
  }
  assert.doesNotThrow(()=>check());
});

test('routed delivery requires the matching restored archive and a current observation of the original nine identities',t=>{
  const f=recoverPacket(t);
  const {directory,write,policy,authorities,oldSigner,read,observe,row,active,journal,timestamp}=f;
  const {lease}=policy;
  const restored:WindowRecord={...active,action:'restore',status:'RESTORED',leaseReference:lease.reference,
    requestedAt:timestamp(66),observedAt:timestamp(67),target:staged.primary,
    routedReopen:{lease,windowSha256:policy.history.windowSha256,permitSha256:policy.permit.sha256}};
  write(releaseId+'-promote.json',{...journal,status:'PRODUCTION_VERIFIED'});
  const now=Date.parse(timestamp(80));
  const history=()=>checkRoutedHistory(directory,provider,policy,authorities,[oldSigner.authority],read,'deliver',now);
  write('production-assignment-window.json',restored);
  assert.throws(history);
  write('production-assignment-window-'+releaseId+'-resumed.json',restored);
  const verified=history();
  const delivery={...f.route,lease,releaseCenter:{...releaseCenter,proofSha256:sha256('proof')}};
  requireRoutedFollowup(verified,delivery,true);
  assert.throws(()=>requireRoutedFollowup(verified,delivery));
  const fresh={...row,observedAt:timestamp(79)};
  const latest=(value:unknown)=>checkRoutedOpening(directory,verified,authorities,now,observe(value));
  assert.equal(latest(fresh).epoch,2);
  assert.throws(()=>latest({...fresh,cutoff:null}));
  const bad=structuredClone(fresh);
  bad.cohorts[1].writers[0].oid='5555';
  assert.throws(()=>latest(bad));
  write('production-assignment-window.json',{...restored,target:staged.fallback});
  assert.throws(history);
});

function cleanupCloseFixture(t:TestContext) {
  const f=unappliedFixture(t);
  const {plan:resume,directory,timestamp,write}=f;
  const {history}=f.sources();
  const operator=signer('second-operator',['resume-stage-window','resume-after-not-applied','native-close-primary']);
  const observer=signer('second-observer',['native-sql-editor-observe']);
  const authorities=[operator.authority,observer.authority];
  const resumePermit=write('resume-2.json',operator.seal(resume));
  const open:WindowRecord={...f.archived,action:'resume',status:'OPEN',leaseReference:resume.lease.reference,
    resumedFrom:history,requestedAt:timestamp(64),observedAt:timestamp(65)};
  saveWindow(directory,open);
  const checkpoint=stageResumeCheckpointPrefix(resume)+'-resume-window.json';
  write(checkpoint,{round:releaseId,project:provider.project,step:'resume-window',status:'OPEN',resumePermitSha256:history.permitSha256});
  const previousWindowSha256=sha256(readFileSync(join(directory,'production-assignment-window.json')));
  const close={...f.close,lease:resume.lease,verification:resume.verification,writerValidThrough:timestamp(115)};
  const envelope=operator.seal(close);
  const closePermit=write('close-2.json',envelope);
  const at=Date.parse(timestamp(66));
  const auth=readNativePermit(envelope,provider,authorities,at);
  const {handoff,sql,readbackSql}=prepareEditorHandoff(auth,envelope.keyId,'b'.repeat(64),at);
  const stem=releaseId+'-after-not-applied-native-close-primary';
  const packet=stem+'-'+handoff.challenge.slice(0,24);
  writeFileSync(join(directory,packet+'.sql'),sql);
  writeFileSync(join(directory,packet+'-readback.sql'),readbackSql);
  const intentSha256=write(stem+'-intent.json',handoff).sha256;
  const readback={...f.readback,permitSha256:auth.permitSha256,challenge:handoff.challenge,observedAt:timestamp(72)};
  const observation={...f.observation,sqlSha256:handoff.sqlSha256,readbackSqlSha256:handoff.readbackSqlSha256,readback};
  const resultName=packet+'-signed-readback.json';
  const signedReadbackSha256=write(resultName,observer.seal(observation)).sha256;
  const policy={...f.policy,cleanupOnly:{windowSha256:previousWindowSha256,intentSha256,signedReadbackSha256,
    resumePermitSha256:resumePermit.sha256,closePermitSha256:closePermit.sha256,authorities}};
  const lease={...f.lease,reference:'cleanup-2',startsAt:timestamp(91),expiresAt:timestamp(110)};
  const witness={schema:'smartkpi.production-stage-resume-cleanup-witness.v1',operation:'cleanup-stage-resume',releaseId,
    databaseProject:provider.databaseProject,scopeSha256:provider.scopeSha256,database:'postgres',sessionUser:'postgres',effectiveUser:'pm_cutover_owner',
    phase:'open',epoch:1,activeDeployment:predecessor.deployment,cutoff:null,observedAt:timestamp(92),
    nativeReadback:{...readback,observedAt:timestamp(92)},standbyBindings:0};
  const cleanup:StageResumeCleanupPermit={schema:'smartkpi.production-stage-resume-cleanup.v1',operation:'cleanup-stage-resume',
    approvalReference:'approved-cleanup-only',releaseId,provider,pair,predecessor,lease,baseEpoch:1,
    verification:resume.verification,databaseWitness:write('cleanup-2-db.json',witness),previousResumeLease:resume.lease,
    previousResumePermitSha256:history.permitSha256,previousWindowSha256,
    unappliedClose:{resumePermit,closePermit,intentSha256,signedReadbackSha256}};
  const issuer=signer('cleanup-only',['cleanup-stage-resume','cleanup-after-unapplied-close']);
  const now=Date.parse(timestamp(93));
  const authorize=(value=cleanup)=>readStageResumeCleanupPermit(issuer.seal(value),provider,[issuer.authority],now);
  const context={issuer:issuer.authority,stageAuthorities:[f.oldSigner.authority],readEvidence:f.read};
  const target=(command:'apply'|'retry'|'reconcile'='apply')=>{
    const {plan,permitSha256}=authorize();
    return readStageCleanupTarget(directory,plan,permitSha256,command,policy,context);
  };
  const request:WindowRecord={...open,action:'cleanup',status:'REQUESTED',leaseReference:lease.reference,requestedAt:timestamp(93),
    observedAt:undefined,cleanup:{permitSha256:authorize().permitSha256,previousWindowSha256,lease}};
  return {...f,resume,open,checkpoint,authority:operator.authority,secondObserver:observer,secondObservation:observation,packet2:packet,
    resultName2:resultName,policy,cleanup,witness,issuer,now,authorizeCleanup:authorize,context,target,request};
}

test('two expired, signed closes allow only restoration and read-only reconciliation after a lost reply',async t=>{
  const f=cleanupCloseFixture(t);
  const {directory,target,request,cleanup,now,witness}=f;
  assert.throws(()=>f.sources(),/FOLLOW_ON_INTENT/);
  const refs=[f.archive.file,f.intent.file,...[f.priorName,f.resultName,f.resultName2,f.checkpoint].map(name=>join(directory,name))];
  const before=refs.map(file=>readFileSync(file));
  const start=target();
  validateStageCleanupWitness(cleanup,witness,now,start.expectedReadback);
  preserveCleanupTarget(start.archive,start.originalBytes);
  saveWindow(directory,request);
  target('retry');
  target('reconcile');
  const calls:boolean[]=[];
  const result=await sendWindowChange(directory,request,cleanup.lease.expiresAt,enabled=>{
    calls.push(enabled);
    throw new Error('response lost');
  },async()=>true);
  assert.deepEqual(calls,[true]);
  assert.equal(result.status,'RESTORED');
  assert.deepEqual(target('reconcile').current.target,predecessor);
  assert.throws(()=>target('retry'),/REQUEST_MISMATCH/);
  assert.throws(()=>target(),/ALREADY_CLOSED/);
  assert.throws(()=>f.sources(),/FOLLOW_ON_INTENT/);
  assert.deepEqual(refs.map(file=>readFileSync(file)),before);
});

test('cleanup requires a distinct limited issuer, pinned history and non-overlapping lease',t=>{
  const f=cleanupCloseFixture(t);
  const {plan,permitSha256}=f.authorizeCleanup();
  const ordinary=signer('ordinary',['cleanup-stage-resume']);
  assert.throws(()=>readStageResumeCleanupPermit(ordinary.seal(plan),provider,[ordinary.authority],f.now),/CLEANUP_ONLY_AUTHORITY/);
  assert.throws(()=>f.authorizeCleanup({...plan,unappliedClose:undefined}),/CLEANUP_ONLY_AUTHORITY/);
  assert.throws(()=>f.authorizeCleanup({...plan,lease:{...plan.lease,expiresAt:f.timestamp(122)}}),/LEASE_INVALID/);
  assert.throws(()=>readStageCleanupTarget(f.directory,plan,permitSha256,'apply',f.policy),/CLOSE_PINS/);
  const alias={...f.issuer.authority,keyId:'privileged',operations:['promote']};
  assert.throws(()=>readStageResumeCleanupPermit(f.issuer.seal(plan),provider,[f.issuer.authority,alias],f.now),/INDEPENDENT_ISSUER/);
  const inspect=()=>readStageCleanupTarget(f.directory,plan,permitSha256,'apply',f.policy,f.context);
  plan.lease.startsAt=f.timestamp(89);
  assert.throws(inspect,/UNAPPLIED_HISTORY/);
  plan.lease.startsAt=f.timestamp(91);
  for(const key of ['windowSha256','signedReadbackSha256','intentSha256','resumePermitSha256','closePermitSha256'] as const){
    const original=f.policy.cleanupOnly[key];
    f.policy.cleanupOnly[key]='f'.repeat(64);
    assert.throws(inspect,/CLOSE_PINS/);
    f.policy.cleanupOnly[key]=original;
  }
  f.context.issuer={...f.issuer.authority,publicKeyPem:f.authority.publicKeyPem};
  assert.throws(inspect,/INDEPENDENT_ISSUER/);
});

test('fresh cleanup needs all nine original writers, zero bindings, open epoch and idle work',t=>{
  const f=cleanupCloseFixture(t);
  const {expectedReadback}=f.target();
  const check=(value:unknown,at=f.now)=>validateStageCleanupWitness(f.cleanup,value,at,expectedReadback);
  assert.throws(()=>validateStageCleanupWitness(f.cleanup,f.witness,f.now),/FRESH_ROSTER/);
  assert.throws(()=>check(f.witness,Date.parse(f.timestamp(98))),/INCUMBENT_WITNESS/);
  for(const change of [{cutoff:{}},{phase:'closed'},{epoch:2},{activeDeployment:staged.primary.deployment},
    {standbyBindings:1},{standbyBindings:undefined},{nativeReadback:undefined}]) {
    assert.throws(()=>check({...f.witness,...change}),/INCUMBENT_WITNESS|FRESH_ROSTER/);
  }
  const row=f.witness.nativeReadback;
  for(const change of [{observedAt:f.timestamp(72)},{unresolvedAdmissions:1},{unresolvedDispatches:1},
    {lanes:row.lanes.map(item=>({...item,held:true}))},{cohorts:row.cohorts.slice(1)}]) {
    assert.throws(()=>check({...f.witness,nativeReadback:{...row,...change}}),/FRESH_ROSTER/);
  }
  for(const [i,group] of row.cohorts.entries()) for(const [j] of group.writers.entries()){
    const copy=structuredClone(f.witness);
    copy.nativeReadback.cohorts[i].writers[j].oid='777';
    assert.throws(()=>check(copy),/FRESH_ROSTER/);
  }
});

test('a route, another intent or an altered archive blocks cleanup even on retry or reconcile',t=>{
  const f=cleanupCloseFixture(t);
  const start=f.target();
  preserveCleanupTarget(start.archive,start.originalBytes);
  saveWindow(f.directory,f.request);
  for(const suffix of ['-promote.json','-rollback.json','-native-close-primary-intent.json.before-retry',
    '-after-not-applied-native-close-primary-intent.json.before-retry','-after-not-applied-native-close-fallback-intent.json',
    '-pipeline-route-primary.json','-pipeline-resumed-'+'a'.repeat(64)+'-resume-window.json']){
    const file=f.write(releaseId+suffix,{});
    for(const action of ['retry','reconcile'] as const) assert.throws(()=>f.target(action),/FOLLOW_ON_INTENT|INCOMPATIBLE_CHECKPOINT/);
    rmSync(file.file);
  }
  const record=readFileSync(join(f.directory,f.checkpoint));
  f.write(f.checkpoint,{status:'OPEN'});
  assert.throws(()=>f.target('retry'),/CHECKPOINT_MISMATCH/);
  writeFileSync(join(f.directory,f.checkpoint),record);
  for(const name of [f.priorName,f.resultName,f.packet2+'.sql',f.packet2+'-readback.sql',f.resultName2]){
    const bytes=readFileSync(join(f.directory,name));
    f.write(name,{});
    assert.throws(()=>f.target('retry'),/HISTORY_CHANGED/);
    writeFileSync(join(f.directory,name),bytes);
  }
  writeFileSync(start.archive,'{}');
  assert.throws(()=>f.target('reconcile'),/WINDOW_CHANGED/);
});

test('the second close signature and expired idle outcome are mandatory even when re-pinned',t=>{
  const f=cleanupCloseFixture(t);
  const replace=(value:unknown)=>{
    const hash=f.write(f.resultName2,value).sha256;
    f.policy.cleanupOnly.signedReadbackSha256=hash;
    f.cleanup.unappliedClose!.signedReadbackSha256=hash;
  };
  replace({...f.secondObserver.seal(f.secondObservation),signature:'invalid'});
  assert.throws(()=>f.target(),/SIGNATURE_INVALID/);
  for(const change of [{observedAt:f.timestamp(70)},{observedAt:f.timestamp(90)},{cutoff:{}},{unresolvedDispatches:1},
    {cohorts:f.readback.cohorts.map(item=>({...item,registered:3}))}]){
    replace(f.secondObserver.seal({...f.secondObservation,readback:{...f.secondObservation.readback,...change}}));
    assert.throws(()=>f.target(),/PRODUCTION_/);
  }
  const drifted=structuredClone(f.secondObservation);
  drifted.readback.cohorts[0].writers[0].passwordExpiresAt=f.timestamp(122);
  replace(f.secondObserver.seal(drifted));
  assert.throws(()=>f.target(),/CLEANUP_ROSTER_CHANGED/);
});

test('a pending cleanup can be observed after expiry but cannot substitute a permit, extend time or reset retry',t=>{
  const f=cleanupCloseFixture(t);
  const start=f.target();
  preserveCleanupTarget(start.archive,start.originalBytes);
  saveWindow(f.directory,f.request);
  const {plan,permitSha256}=readStageResumeCleanupPermit(f.issuer.seal(f.cleanup),provider,[f.issuer.authority],Date.parse(f.timestamp(120)),true);
  const pending=readStageCleanupTarget(f.directory,plan,permitSha256,'reconcile',f.policy,f.context);
  assert.equal(pending.current.status,'REQUESTED');
  assert.throws(()=>validateStageCleanupWitness(plan,f.witness,Date.parse(f.timestamp(98)),pending.expectedReadback),/INCUMBENT_WITNESS/);
  assert.throws(()=>readStageCleanupTarget(f.directory,plan,'c'.repeat(64),'retry',f.policy,f.context),/REQUEST_MISMATCH/);
  const retry={...f.request,retryOf:windowRetryOf(f.request)};
  saveWindow(f.directory,retry);
  assert.throws(()=>windowRetryOf(f.target('retry').current),/RETRY_ALREADY_USED/);
});

test('a signed, expired and unapplied close allows one separately authorized window without touching old files', async t=>{
  const f=unappliedFixture(t);
  const {directory,plan,now}=f;
  const {permitSha256}=f.authorize();
  const {archived,history,original}=f.sources();
  const before=[f.archive.file,join(directory,f.priorName),f.intent.file,join(directory,f.resultName)];
  const bytes=before.map(file=>readFileSync(file));
  requireStageResumeWindow('apply',readWindow(directory),archived,plan,permitSha256);
  validateStageResumeDatabase(plan,f.witness,original,now);
  const request:WindowRecord={...archived,action:'resume',status:'REQUESTED',observedAt:undefined,leaseReference:plan.lease.reference,
    requestedAt:f.timestamp(64),resumedFrom:history};
  assert.equal((await sendWindowChange(directory,request,plan.lease.expiresAt,enabled=>assert.equal(enabled,false),async()=>false)).status,'OPEN');
  assertActiveWindow(directory,plan);
  requireStageResumeWindow('reconcile',readWindow(directory),archived,plan,permitSha256);
  const step=pipelineSteps('primary-resume').find(s=>s.operation==='native-close-primary')!;
  assert.equal(childAction(directory,releaseId,step),'apply');
  const fresh=f.write(releaseId+'-after-not-applied-native-close-primary-intent.json',{status:'REQUESTED'});
  assert.equal(childAction(directory,releaseId,step),'reconcile');
  assert.throws(f.sources,/FOLLOW_ON_INTENT/);
  rmSync(fresh.file);
  const abort={...request,action:'abort' as const};
  assert.equal((await sendWindowChange(directory,abort,plan.lease.expiresAt,enabled=>assert.equal(enabled,true),async()=>true)).status,'RESTORED');
  assert.deepEqual(before.map(file=>readFileSync(file)),bytes);
  assert.match(windowArchivePath(directory,releaseId,history),/-resumed-after-not-applied.json$/);
  assert.throws(f.sources,/FOLLOW_ON_INTENT/);
});

test('an ordinary permit, wrong history pins or reused lease cannot authorize another resume',t=>{
  const f=unappliedFixture(t);
  assert.throws(()=>readStageResumePermit(f.resumeSigner.seal(f.plan),provider,f.authorities,f.now),/UNAPPLIED_AUTHORITY/);
  assert.throws(()=>readOriginalStagePair(f.directory,f.plan,f.authorize().permitSha256,f.authorities,f.read,f.now),/UNAPPLIED_HISTORY/);
  f.policy.releaseId='ffffffff';
  assert.throws(f.sources,/UNAPPLIED_HISTORY/);
  f.policy.releaseId=releaseId;
  f.plan.lease.reference=f.lease.reference;
  assert.throws(f.sources,/UNAPPLIED/);
  f.plan.lease.reference='new-exact-lease';
  f.plan.lease.startsAt=f.timestamp(59);
  assert.throws(f.sources,/UNAPPLIED/);
});

test('signed historical readbacks must prove the exact unapplied transition, chronology and untouched writers',t=>{
  const f=unappliedFixture(t);
  for(const patch of [{observedAt:f.timestamp(4)},{observedAt:f.timestamp(8)},{phase:'closed'},{epoch:2},{cutoff:{epoch:1}},
    {unresolvedAdmissions:1},{unresolvedDispatches:1},{lanes:f.readback.lanes.map(l=>({...l,held:true}))},
    {challenge:'b'.repeat(64)},{cohorts:f.readback.cohorts.map((c,i)=>i!==1?c:{...c,epochs:[1]})},
    ...[{oid:'4567'},{activatedEpoch:1},{eligible:false},{passwordExpiresAt:f.timestamp(30)}].map(change=>({
      cohorts:f.readback.cohorts.map((c,i)=>i!==1?c:{...c,writers:c.writers.map((w,j)=>j?w:{...w,...change})})}))]){
    const signed=f.observer.seal({...f.observation,readback:{...f.readback,...patch}});
    f.proof.signedReadbackSha256=f.policy.signedReadbackSha256=f.write(f.resultName,signed).sha256;
    assert.throws(f.sources,/PRODUCTION_(HOST|NATIVE)/);
  }
  f.proof.signedReadbackSha256=f.policy.signedReadbackSha256=f.write(f.resultName,f.operator.seal(f.observation)).sha256;
  assert.throws(f.sources,/INDEPENDENT_OBSERVER/);
});

test('prior attempts, extra native files, route receipts, SQL changes and stale historical authorities block reuse',t=>{
  const f=unappliedFixture(t);
  for(const suffix of ['-native-close-primary-intent.json.before-retry','-native-close-fallback-intent.json','-promote.json','-rollback.json',
    '-pipeline-recovery.json','-after-not-applied-native-reopen-primary-intent.json']){
    const file=f.write(releaseId+suffix,{});
    assert.throws(f.sources,/FOLLOW_ON_INTENT|INCOMPATIBLE_CHECKPOINT/);
    rmSync(file.file);
  }
  const backup=f.policy.authorities[0].operations;
  f.policy.authorities[0].operations=backup.filter(x=>x!=='assignment-window');
  assert.throws(f.sources,/UNAPPLIED_ABORT/);
  f.policy.authorities[0].operations=backup;
  writeFileSync(join(f.directory,f.packet+'.sql'),'changed');
  assert.throws(f.sources,/UNAPPLIED/);
});

test('the driver starts only against the exact restored archive, never a fallback or a pre-seeded lease',t=>{
  const f=unappliedFixture(t);
  const resume=f.authorize();
  const enter=()=>requireResumePipelineEntry(f.directory,'primary-resume',releaseId,resume);
  enter();
  assert.throws(()=>requireResumePipelineEntry(f.directory,'fallback',releaseId,resume),/LEASE_MISMATCH/);
  const fake=f.write(stageResumeCheckpointPrefix(f.plan)+'-resume-window.json',{status:'OPEN'});
  assert.throws(enter,/FOLLOW_ON_INTENT/);
  rmSync(fake.file);
  saveWindow(f.directory,{...f.archived,status:'OPEN'});
  assert.throws(enter,/LEASE_MISMATCH/);
  saveWindow(f.directory,f.archived);
  const {original,history}=f.sources();
  for(const patch of [{cutoff:{epoch:1}},{epoch:2},{observedAt:f.timestamp(58)},
    {cutoff:undefined},{unresolvedAdmissions:1},{unresolvedDispatches:1},{lanes:[]},
    {lanes:f.witness.lanes.map(l=>({...l,held:true}))},
    {writers:f.witness.writers.map(w=>({...w,deployment:staged[w.slot].deployment}))},{writers:f.freshWitness.writers},
    {writers:f.witness.writers.map((w,i)=>i?w:{...w,oid:'5555'})}]){
    assert.throws(()=>validateStageResumeDatabase(f.plan,{...f.witness,...patch},original,f.now),/DATABASE/);
  }
  const active:WindowRecord={...f.archived,action:'resume',status:'OPEN',resumedFrom:history,leaseReference:f.plan.lease.reference};
  saveWindow(f.directory,active);
  enter();
  requireResumePipelineEntry(f.directory,'fallback',releaseId,resume);
  requireResumeInput(resume,f.current.seal(f.plan).payload);
  const changed=f.current.seal({...f.plan,approvalReference:'same-lease-other-approval'});
  assert.throws(()=>requireResumeInput(resume,changed.payload),/INPUT_CHANGED/);
  requireResumeOpen(f.directory,resume);
  assert.throws(()=>requireResumeOpen(f.directory,{...resume,permitSha256:sha256(changed.payload)}),/OPEN_MISMATCH/);
  assert.equal(history.afterNotApplied?.rosterSha256,nativeRosterDigest(f.close));
  const other=structuredClone(f.close);
  other.staged.primary.writers[0].oid='4567';
  assert.notEqual(history.afterNotApplied?.rosterSha256,nativeRosterDigest(other));
  for(const flow of ['primary-resume','fallback'] as const) {
    for(const step of pipelineSteps(flow).filter(s=>s.tool==='native')) {
      assert.equal(nativeOperationStem(f.directory,releaseId,step.operation),releaseId+'-after-not-applied-'+step.operation);
    }
  }
  f.write(f.resultName,{status:'NOT_APPLIED'});
  assert.throws(()=>assertActiveWindow(f.directory,f.plan),/UNAPPLIED_HISTORY_CHANGED/);
});

test('a fresh signature cannot replace missing abort authorization, old binding or independent verification',t=>{
  const f=unappliedFixture(t);
  const saved={...f.proof};
  for(const change of [{assignmentWindow:['abort','open']},{lease:f.plan.lease},{releaseCenter:{recovery:{sha256:'x'}}},
    {verification:{...f.abort.verification,manifest:f.write('swapped.json',{different:true})}},
    {databaseWitness:f.write('expired-abort.json',{...f.freshWitness,observedAt:f.timestamp(3)})}]){
    f.proof.abortPermit=f.write('bad-abort.json',f.operator.seal({...f.abort,...change}));
    assert.throws(f.sources,/UNAPPLIED/);
  }
  Object.assign(f.proof,saved);
  const old=f.operator.seal(f.close);
  f.proof.closePermit=f.write('wrong-close.json',{...old,payload:JSON.stringify({...f.close,fenceEpoch:3})});
  assert.throws(f.sources,/SIGNATURE_INVALID/);
  Object.assign(f.proof,saved);
  f.write(stageResumeCheckpointPrefix(f.prior)+'-resume-window.json',{status:'OPEN',step:'resume-window'});
  assert.throws(f.sources,/UNAPPLIED_CHECKPOINT/);
});

test('a separately permitted cleanup can restore an expired second resume only before any new native work',async t=>{
  const f=unappliedFixture(t);
  const {directory,plan:resume}=f;
  const {history}=f.sources();
  const oldFiles=[f.archive.file,join(directory,f.priorName),f.intent.file,join(directory,f.resultName)];
  const before=oldFiles.map(file=>readFileSync(file));
  const open:WindowRecord={...f.archived,action:'resume',status:'OPEN',leaseReference:resume.lease.reference,
    resumedFrom:history,requestedAt:f.timestamp(64),observedAt:f.timestamp(65)};
  saveWindow(directory,open);
  const witness={schema:'smartkpi.production-stage-resume-cleanup-witness.v1',operation:'cleanup-stage-resume',releaseId,
    databaseProject:provider.databaseProject,scopeSha256:provider.scopeSha256,database:'postgres',sessionUser:'postgres',effectiveUser:'pm_cutover_owner',
    phase:'open',epoch:1,activeDeployment:predecessor.deployment,cutoff:null,observedAt:f.timestamp(92)};
  const lease={...f.lease,reference:'separate-cleanup',startsAt:f.timestamp(91),expiresAt:f.timestamp(110)};
  const cleanup:StageResumeCleanupPermit={schema:'smartkpi.production-stage-resume-cleanup.v1',operation:'cleanup-stage-resume',
    approvalReference:'approved-cleanup-only',releaseId,provider,pair,predecessor,lease,baseEpoch:1,
    verification:resume.verification,databaseWitness:f.write('cleanup-db.json',witness),previousResumeLease:resume.lease,
    previousResumePermitSha256:history.permitSha256,previousWindowSha256:sha256(readFileSync(join(directory,'production-assignment-window.json')))};
  const issuer=signer('cleanup-only',['cleanup-stage-resume']);
  const now=Date.parse(f.timestamp(93));
  const {plan,permitSha256}=readStageResumeCleanupPermit(issuer.seal(cleanup),provider,[issuer.authority],now);
  validateStageCleanupWitness(plan,witness,now);
  const target=(command:'apply'|'retry'|'reconcile')=>readStageCleanupTarget(directory,plan,permitSha256,command,f.policy);
  assert.throws(()=>readStageCleanupTarget(directory,plan,permitSha256,'apply'),/UNAPPLIED_HISTORY/);
  const start=target('apply');
  preserveCleanupTarget(start.archive,start.originalBytes);
  const request:WindowRecord={...open,action:'cleanup',status:'REQUESTED',leaseReference:lease.reference,requestedAt:f.timestamp(93),
    observedAt:undefined,cleanup:{permitSha256,previousWindowSha256:plan.previousWindowSha256,lease}};
  saveWindow(directory,request);
  target('retry');
  target('reconcile');
  for(const suffix of ['-after-not-applied-native-close-primary-intent.json','-promote.json','-native-close-primary-intent.json.before-retry']){
    const extra=f.write(releaseId+suffix,{status:'REQUESTED'});
    assert.throws(()=>target('retry'),/FOLLOW_ON_INTENT/);
    assert.throws(()=>target('reconcile'),/FOLLOW_ON_INTENT/);
    rmSync(extra.file);
  }
  assert.equal((await sendWindowChange(directory,request,lease.expiresAt,on=>assert.equal(on,true),async()=>true)).status,'RESTORED');
  assert.equal(target('reconcile').current.status,'RESTORED');
  assert.throws(()=>target('apply'),/CLEANUP_ALREADY_CLOSED/);
  assert.deepEqual(oldFiles.map(file=>readFileSync(file)),before);
});

test('the route consumes the exact close receipt and all later witnesses preserve the six OIDs',t=>{
  const f=unappliedFixture(t);
  const {directory,plan,now}=f;
  const {history}=f.sources();
  saveWindow(directory,{...f.archived,resumedFrom:history,action:'resume',status:'OPEN',leaseReference:plan.lease.reference});
  const changed=(row:typeof f.witness)=>({...row,writers:row.writers.map((w,i)=>i?w:{...w,oid:'4567'})});
  const abort={...f.abort,lease:plan.lease,databaseWitness:plan.databaseWitness};
  requireUnappliedWitness(directory,abort,f.witness,'abort',now);
  const pending=f.write(releaseId+'-after-not-applied-native-close-primary-intent.json',{status:'REQUESTED'});
  assert.throws(()=>requireUnappliedWitness(directory,abort,f.witness,'abort',now),/FOLLOW_ON_INTENT/);
  rmSync(pending.file);
  assert.throws(()=>requireUnappliedWitness(directory,abort,changed(f.witness),'abort',now),/WRITERS_CHANGED/);
  assert.throws(()=>requireUnappliedWitness(directory,abort,{...f.witness,epoch:2},'abort',now),/ABORT_REQUIRED/);
  for (const slot of slots) {
    const operation=slot==='primary'?'promote':'rollback';
    for (const phase of ['close','reopen'] as const) {
      const step=phase+'-'+slot;
      const closed=phase==='close';
      const snapshot={...f.witness,operation,observedAt:f.timestamp(63),phase:closed?'closed':'open',epoch:closed?1:2,
        activeDeployment:closed?null:staged[slot].deployment,cutoff:{epoch:1,highWater:2,closedAt:f.timestamp(62)},
        writers:f.witness.writers.map(w=>({...w,deployment:staged[w.slot].deployment,activatedEpoch:!closed&&w.slot===slot?2:null}))};
      const witness=f.write(releaseId+'-after-not-applied-native-'+step+'-witness-fixture.json',snapshot);
      const permit:Permit={schema:'smartkpi.production-host-permit.v1',operation,provider,releaseId,predecessor,pair,
        lease:plan.lease,verification:plan.verification,staged,databaseWitness:witness};
      const record={round:releaseId,project:provider.project,step,status:'VERIFIED',resumePermitSha256:history.permitSha256,
        nativeEvidence:{epoch:snapshot.epoch,phase:snapshot.phase,witness:witness.file,sha256:witness.sha256,cutoff:snapshot.cutoff}};
      const path=stageResumeCheckpointPrefix(plan)+'-'+step+'.json';
      f.write(path,record);
      requireUnappliedWitness(directory,permit,snapshot,phase,now);
      const substituted={...snapshot,writers:snapshot.writers.map((w,i)=>i?w:{...w,oid:'4321'})};
      assert.throws(()=>requireUnappliedWitness(directory,permit,substituted,phase,now),/WRITERS_CHANGED/);
      assert.throws(()=>requireUnappliedWitness(directory,permit,{...snapshot,epoch:3},phase,now),/NATIVE_CHECKPOINT/);
      const refreshed={...snapshot,observedAt:f.timestamp(64)};
      const other={...permit,databaseWitness:f.write('other.json',refreshed)};
      if(closed) assert.throws(()=>requireUnappliedWitness(directory,other,refreshed,phase,now),/EVIDENCE_MISMATCH/);
      else requireUnappliedWitness(directory,other,refreshed,phase,now);
      f.write(path,{...record,resumePermitSha256:sha256('different')});
      assert.throws(()=>requireUnappliedWitness(directory,permit,snapshot,phase,now),/NATIVE_CHECKPOINT/);
    }
  }
});

test('a delayed route can re-observe only its original signed SQL Editor close under the same live lease',t=>{
  const f=unappliedFixture(t);
  const {directory,plan,readback,timestamp}=f;
  const {history}=f.sources();
  saveWindow(directory,{...f.archived,resumedFrom:history,action:'resume',status:'OPEN',leaseReference:plan.lease.reference});
  const issuer=signer('new-close',['native-close-primary','native-close-fallback']);
  const observer=signer('new-observer',['native-sql-editor-observe']);
  const authorities=[issuer.authority,observer.authority];
  const at=Date.parse(timestamp(73));
  for (const slot of slots) {
    const operation=slot==='primary'?'promote':'rollback';
    const step='close-'+slot;
    const cutoff={epoch:1,highWater:2,closedAt:timestamp(slot==='primary'?65:63)};
    const close:NativePermit={...f.close,lease:plan.lease,operation:slot==='primary'?'native-close-primary':'native-close-fallback',
      ...(slot==='fallback' && {existingFence:{canonical:predecessor,cutoff}})};
    const envelope=issuer.seal(close), bytes=JSON.stringify(envelope), envelopeSha256=sha256(bytes);
    writeFileSync(join(directory,releaseId+'-permit-'+envelopeSha256+'.json'),bytes);
    const auth=readNativePermit(envelope,provider,authorities,at);
    const {handoff,sql,readbackSql}=prepareEditorHandoff(auth,envelope.keyId,sha256(slot),Date.parse(timestamp(64)));
    const stem=releaseId+'-after-not-applied-native-'+step;
    const prefix=stem+'-'+handoff.challenge.slice(0,24);
    f.write(stem+'-intent.json',handoff);
    writeFileSync(join(directory,prefix+'.sql'),sql);
    writeFileSync(join(directory,prefix+'-readback.sql'),readbackSql);
    const challenge=handoff.challenge;
    const observation={...f.observation,sqlSha256:handoff.sqlSha256,readbackSqlSha256:handoff.readbackSqlSha256,
      readback:{...readback,operation:close.operation,challenge,permitSha256:auth.permitSha256,phase:'closed',cutoff,
        activeDeployment:null,stateScopeSha256:null,observedAt:timestamp(66),cohorts:readback.cohorts.map(group=>
          group.name==='predecessor'?group:{...group,registered:3,exact:3,epochs:[null]})}};
    const first=observer.seal(observation);
    f.write(prefix+'-signed-readback.json',first);
    const verified=verifyEditorReadback(auth,handoff,first,authorities,Date.parse(timestamp(67)));
    assert.equal(verified.status,'VERIFIED');
    const original=verified.witness;
    const saved=f.write(stem+'-witness-fixture.json',original);
    const record={round:releaseId,project:provider.project,step,status:'VERIFIED',resumePermitSha256:history.permitSha256,
      nativeEvidence:{epoch:1,phase:'closed',witness:saved.file,sha256:saved.sha256,cutoff}};
    const checkpoint=f.write(stageResumeCheckpointPrefix(plan)+'-'+step+'.json',record);
    const permit:Permit={schema:'smartkpi.production-host-permit.v1',operation,provider,releaseId,predecessor,pair,
      lease:plan.lease,verification:plan.verification,staged,databaseWitness:saved};
    assert.throws(()=>requireUnappliedWitness(directory,permit,original,'close',at,authorities),/FRESH_DATABASE_SCOPE/);
    const fresh={...original,observedAt:timestamp(72)};
    const refresh=(change:object={},newSigner=observer)=>{
      const signed=newSigner.seal({...observation,readback:{...observation.readback,observedAt:fresh.observedAt,...change}});
      const payload=JSON.stringify(signed), observationSha256=sha256(payload);
      const path=join(directory,prefix+'-refresh-'+observationSha256+'.json');
      writeFileSync(path,payload,{flag:'wx'});
      return {...permit,databaseWitness:f.write(step+'-refresh.json',fresh),closeRefresh:{envelopeSha256,observationSha256}};
    };
    const updated=refresh();
    requireUnappliedWitness(directory,updated,fresh,'close',at,authorities);
    assert.throws(()=>requireUnappliedWitness(directory,refresh({challenge:sha256('other')}),fresh,'close',at,authorities),/SCOPE_MISMATCH/);
    assert.throws(()=>requireUnappliedWitness(directory,refresh({},issuer),fresh,'close',at,authorities),/INDEPENDENT_OBSERVER/);
    assert.throws(()=>requireUnappliedWitness(directory,updated,{...fresh,cutoff:{...cutoff,highWater:3}},'close',at,authorities),/EVIDENCE_MISMATCH/);
    assert.throws(()=>requireUnappliedWitness(directory,updated,{...fresh,unresolvedAdmissions:1},'close',at,authorities),/READBACK_CHANGED/);
    assert.equal(sha256(readFileSync(checkpoint.file)),checkpoint.sha256);
    assert.equal(sha256(readFileSync(saved.file)),saved.sha256);
  }
});

test('a close must identify the Issue selection that Stage authorized even for a legacy resume',t=>{
  const f=unappliedFixture(t);
  f.sources();
  const proof={...f.proof};
  f.proof.closePermit=f.write('missing.json',f.operator.seal({...f.close,releaseCenter:undefined}));
  assert.throws(f.sources,/UNAPPLIED_SCOPE/);
  Object.assign(f.proof,proof);
  Object.assign(f.plan,{releaseCenter:{...releaseCenter,actorId:'different-operator'}});
  assert.throws(f.sources,/UNAPPLIED_SCOPE/);
  Object.assign(f.plan,{releaseCenter});
  f.write(stageResumeCheckpointPrefix(f.prior)+'-resume-window.json',{padding:'x'.repeat(1024*1024)});
  assert.throws(f.sources,/UNAPPLIED_FILE_REQUIRED/);
});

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
