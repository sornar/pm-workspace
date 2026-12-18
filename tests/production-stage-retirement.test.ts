import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test, type TestContext} from 'node:test';
import {readPermit, sha256, type EvidenceFile, type Journal, type Permit, type Provider} from '../server/production-host.ts';
import {
  assertDistinctStageRetirementAuthority, makeStageRetirementReceipt, publishStageRetirementReceipt,
  readOriginalPartialStage, readStageRetirementPermit, readStageRetirementReceipt,
  stageRetirementReceiptPath, validateStageRetirementWitness, type StageRetirementPermit,
} from '../server/production-stage-retirement.ts';
import {saveWindow, windowArchivePath, type WindowRecord} from '../server/production-window.ts';
import {assertStageRoundNotRetired, checkEarlierIntents, executeStageRetirement, historicalStageAuthorities, type Host} from '../scripts/operate-production-release.ts';

const provider: Provider = {
  project:'prj_fixture', projectName:'fixture', team:'test', teamId:'team_fixture', domain:'fixture.vercel.app',
  region:'sin1', databaseProject:'abcdefghijklmnopqrst', databasePooler:'aws-1-synthetic.pooler.supabase.com', scopeSha256:'a'.repeat(64),
};
const pair = {primary:'1'.repeat(40), fallback:'2'.repeat(40)};
const predecessor = {deployment:'dpl_Incumbent',candidate:pair.fallback};
const fallback = {deployment:'dpl_UnboundFallback',candidate:pair.fallback};
const releaseId = 'a1b2c3d4';
const epoch = 3;

function signer(keyId: string, operations: string[]) {
  const {publicKey,privateKey} = generateKeyPairSync('ed25519');
  const authority = {keyId,operations,publicKeyPem:publicKey.export({type:'spki',format:'pem'}).toString()};
  return {authority,seal(plan: object) {
    const payload = JSON.stringify(plan);
    return {keyId,payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
  }};
}

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(),'smartkpi-stage-retirement-'));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const now = Date.now();
  const timestamp = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const oldLease = {reference:'stage-approval',operator:'fixture-operator',startsAt:timestamp(-55),expiresAt:timestamp(-15)};
  const lease = {reference:'retirement-approval',operator:'fixture-operator',startsAt:timestamp(-2),expiresAt:timestamp(19)};
  const stageSigner = signer('original-stage',['stage-fallback','stage-primary','assignment-window']);
  const retirementSigner = signer('retirement',['retire-partial-stage']);
  const originalAuthorities = [stageSigner.authority];
  const retirementAuthorities = [retirementSigner.authority];
  const write = (name: string, value: unknown): EvidenceFile => {
    const file = join(directory,name);
    const bytes = JSON.stringify(value,null,2) + '\n';
    writeFileSync(file,bytes);
    return {file,sha256:sha256(bytes)};
  };
  const read = (ref: EvidenceFile) => readFileSync(ref.file);
  const verification = {candidateRepo:directory,manifest:write('manifest.json',{}),bundle:write('bundle.json',{}),hostedCi:write('ci.json',{})};
  const writerRows = (['fallback','primary'] as const).flatMap((slot,i) =>
    (['workspace','kpi','ingress'] as const).map((store,j) => ({slot,store,oid:String(1001+i*3+j),
      identitySha256:sha256(slot+'-'+store),eligible:true,activatedEpoch:null,passwordExpiresAt:timestamp(90)})));
  const originalWitness = {
    schema:'smartkpi.production-host-database-witness.v1',operation:'stage-fallback',releaseId,
    databaseProject:provider.databaseProject,scopeSha256:provider.scopeSha256,database:'postgres',
    sessionUser:'postgres',effectiveUser:'pm_cutover_owner',activeDeployment:predecessor.deployment,
    phase:'open',epoch,writers:writerRows,observedAt:timestamp(-41),
  };
  const archiveSha256 = sha256('same-fallback-release-archive');
  const inputSha256 = sha256('original-stage-input');
  const packaging = {candidate:pair.fallback,tree:'4'.repeat(40),ref:'refs/heads/sornar/dev/release/fixture-fallback',
    toolingCommit:pair.fallback,packagerSha256:sha256('packager'),run:'123',attempt:1,artifactId:456,
    artifactSha256:sha256('provider-zip'),archiveSha256};
  const writers = writerRows.filter(row => row.slot === 'fallback').map(({store,identitySha256}) => ({store,identitySha256}));
  const artifact = {directory,archiveSha256,inputSha256,packaging:write('fallback-packaging.json',packaging),writers};
  const stagePermit: Permit & {assignmentWindow:string[]} = {
    schema:'smartkpi.production-host-permit.v1',operation:'stage-fallback',releaseId,provider,pair,predecessor,
    lease:oldLease,verification,databaseWitness:write('stage-witness.json',originalWitness),artifact,assignmentWindow:['open','abort'],
  };
  const abortPermit = {
    ...stagePermit,assignmentWindow:['abort'],
    databaseWitness:write('abort-witness.json',{...originalWitness,observedAt:timestamp(-24)}),
  };
  const stageEnvelope = stageSigner.seal(stagePermit);
  const abortEnvelope = stageSigner.seal(abortPermit);
  const journal: Journal & {host:string} = {
    releaseId,operation:'stage-fallback',permitSha256:sha256(stageEnvelope.payload),project:provider.project,pair,predecessor,
    status:'READY_AWAITING_BINDING',requestedAt:timestamp(-40),databaseEpoch:epoch,nonce:sha256('unconfirmed-runtime'),
    expiresAt:timestamp(-20),leaseReference:oldLease.reference,leaseExpiresAt:oldLease.expiresAt,
    archiveSha256,inputSha256,packaging:{run:packaging.run,artifactId:packaging.artifactId},
    deployment:fallback.deployment,host:'unbound-fallback.vercel.app',
  };
  const archive: WindowRecord = {releaseId,project:provider.project,pair,leaseReference:oldLease.reference,
    initial:predecessor,target:predecessor,action:'abort',status:'RESTORED',requestedAt:timestamp(-23),observedAt:timestamp(-22)};
  const journalName = releaseId+'-stage-fallback.json';
  const archiveName = 'production-assignment-window-'+releaseId+'.json';
  const journalRef = write(journalName,journal);
  const archiveRef = write(archiveName,archive);
  saveWindow(directory,archive);
  const witness = {
    schema:'smartkpi.production-stage-retirement-witness.v1',operation:'retire-partial-stage',releaseId,
    databaseProject:provider.databaseProject,scopeSha256:provider.scopeSha256,database:'postgres',
    sessionUser:'postgres',effectiveUser:'pm_cutover_owner',phase:'open',epoch,
    activeDeployment:predecessor.deployment,cutoff:null,observedAt:timestamp(-1),
  };
  const plan: StageRetirementPermit = {
    schema:'smartkpi.production-stage-retirement.v1',operation:'retire-partial-stage',
    approvalReference:'confirmed-separate-recovery-approval',releaseId,provider,pair,predecessor,lease,verification,
    databaseWitness:write('retirement-witness.json',witness),baseEpoch:epoch,fallback,
    originalPermit:write('stage-signed.json',stageEnvelope),abortPermit:write('abort-signed.json',abortEnvelope),
    originalJournalSha256:journalRef.sha256,originalWindowSha256:archiveRef.sha256,
  };
  const envelope = retirementSigner.seal(plan);
  const authorize = (input: unknown = envelope, at = now) => readStageRetirementPermit(input,provider,retirementAuthorities,at);
  const original = (permit: StageRetirementPermit = plan) => readOriginalPartialStage(directory,permit,originalAuthorities,read,now);
  const receipt = () => makeStageRetirementReceipt(authorize(),timestamp(0));
  const validateReceipt = (input: unknown, at = now) =>
    readStageRetirementReceipt(input,directory,provider,retirementAuthorities,originalAuthorities,read,at);
  const snapshot = () => Object.fromEntries(readdirSync(directory).sort().map(file => [file,readFileSync(join(directory,file))]));
  return {directory,now,timestamp,lease,oldLease,stageSigner,retirementSigner,stagePermit,abortPermit,stageEnvelope,abortEnvelope,
    plan,envelope,journal,journalName,journalRef,archive,archiveName,archiveRef,artifact,packaging,witness,write,
    authorize,original,receipt,validateReceipt,snapshot};
}

test('an exact restored fallback intent retires with original artifacts and no runtime binding', t => {
  const f = fixture(t);
  const originalFiles = f.snapshot();
  const original = f.original();
  assert.equal(original.journal.status,'READY_AWAITING_BINDING');
  assert.equal(original.journal.deployment,fallback.deployment);
  assert.equal(original.journal.archiveSha256,f.artifact.archiveSha256);
  assert.equal(original.journal.inputSha256,f.artifact.inputSha256);
  assert.deepEqual(original.journal.packaging,{run:f.packaging.run,artifactId:f.packaging.artifactId});
  assert.ok(!Object.hasOwn(original.journal,'binding'));
  assert.ok(!Object.hasOwn(original.journal,'probeAttemptedAt'));
  assert.equal(original.window.status,'RESTORED');
  assert.deepEqual(original.window.target,predecessor);
  validateStageRetirementWitness(f.plan,f.witness,f.now);
  const receipt = f.receipt();
  assert.equal(receipt.status,'STAGE_RETIRED_UNBOUND');
  assert.equal(stageRetirementReceiptPath(f.directory,releaseId),join(f.directory,releaseId+'-stage-retirement.json'));
  f.validateReceipt(receipt);
  assert.deepEqual(f.snapshot(),originalFiles);
});

test('retirement authorization rejects a Stage signer, tampering and another project or pair', t => {
  const f = fixture(t);
  assert.throws(() => readStageRetirementPermit(f.stageSigner.seal(f.plan),provider,[f.stageSigner.authority],f.now));
  assert.throws(() => f.authorize({...f.envelope,payload:JSON.stringify({...f.plan,approvalReference:'rewritten'})}));
  assert.throws(() => f.authorize(f.retirementSigner.seal({...f.plan,provider:{...provider,project:'prj_Elsewhere'}})));
  assert.throws(() => f.authorize(f.retirementSigner.seal({...f.plan,fallback:{...fallback,candidate:pair.primary}})));
  assert.throws(() => f.original({...f.plan,releaseId:'deadbeef'}));
  assert.throws(() => f.original({...f.plan,predecessor:{...predecessor,deployment:'dpl_OtherIncumbent'}}));
});

test('referenced history, packaging and dispatch witnesses cannot be altered or omitted', t => {
  const f = fixture(t);
  for (const file of [f.journalRef.file,f.archiveRef.file,f.artifact.packaging.file,f.stagePermit.databaseWitness.file,f.abortPermit.databaseWitness.file]) {
    const original = readFileSync(file);
    writeFileSync(file,Buffer.concat([original,Buffer.from('\n')]));
    assert.throws(() => f.original());
    rmSync(file);
    assert.throws(() => f.original());
    writeFileSync(file,original,{flag:'wx'});
  }
  assert.doesNotThrow(() => f.original());
});

test('the original Stage and abort both have to be signed and bound to the same artifact and incumbent', t => {
  const f = fixture(t);
  const badStage = f.write('unverified-stage.json',{...f.stageEnvelope,payload:JSON.stringify({...f.stagePermit,releaseId:'deadbeef'})});
  assert.throws(() => f.original({...f.plan,originalPermit:badStage}));
  const badAbort = f.write('unverified-abort.json',{...f.abortEnvelope,payload:JSON.stringify({...f.abortPermit,assignmentWindow:['open']})});
  assert.throws(() => f.original({...f.plan,abortPermit:badAbort}));
  const openOnly = f.write('open-only.json',f.stageSigner.seal({...f.abortPermit,assignmentWindow:['open']}));
  assert.throws(() => f.original({...f.plan,abortPermit:openOnly}));
  const otherArtifact = f.write('wrong-artifact-abort.json',f.stageSigner.seal({...f.abortPermit,
    artifact:{...f.artifact,inputSha256:sha256('different-input')}}));
  assert.throws(() => f.original({...f.plan,abortPermit:otherArtifact}));
  const unrelated = signer('unrelated-stage',['stage-fallback']);
  const signedElsewhere = f.write('unrelated-abort.json',unrelated.seal(f.abortPermit));
  assert.throws(() => f.original({...f.plan,abortPermit:signedElsewhere}));
});

test('pending, already bound, or wrong-deployment journals cannot be retired as an unbound fallback', t => {
  const f = fixture(t);
  for (const journal of [{...f.journal,status:'REQUESTED'}, {...f.journal,status:'STAGED_AND_BOUND'},
    {...f.journal,deployment:'dpl_Other'}, {...f.journal,binding:{...fallback,host:f.journal.host,writers:f.artifact.writers}}]) {
    const changed = f.write(f.journalName,journal);
    assert.throws(() => f.original({...f.plan,originalJournalSha256:changed.sha256}));
  }
});

test('an unrestored, resumed, Primary, native or routing intent is never consumed by partial Stage retirement', t => {
  const f = fixture(t);
  for (const archive of [{...f.archive,status:'OPEN',action:'open'}, {...f.archive,status:'REQUESTED'},
    {...f.archive,target:{...predecessor,deployment:'dpl_Unrelated'}}, {...f.archive,action:'restore'}]) {
    const changed = f.write(f.archiveName,archive);
    assert.throws(() => f.original({...f.plan,originalWindowSha256:changed.sha256}));
  }
  f.write(f.archiveName,f.archive);
  const intents = [releaseId+'-stage-primary.json',releaseId+'-promote.json',releaseId+'-rollback.json',
    releaseId+'-native-close-primary-intent.json',releaseId+'-pipeline-route-primary.json',
    'production-assignment-window-'+releaseId+'-resumed.json'];
  for (const name of intents) {
    const intent = f.write(name,{status:'REQUESTED'});
    assert.throws(() => f.original());
    rmSync(intent.file);
  }
  assert.equal(windowArchivePath(f.directory,releaseId),f.archiveRef.file);
});

test('live scope expires but an earlier receipt revalidates its exact historical witness', t => {
  const f = fixture(t);
  const receipt = f.receipt();
  assert.throws(() => f.authorize(f.envelope,Date.parse(f.lease.expiresAt)));
  assert.doesNotThrow(() => f.validateReceipt(receipt,f.now + 60*60_000));
  assert.throws(() => f.validateReceipt({...receipt,verifiedAt:f.lease.expiresAt}));
  assert.throws(() => f.validateReceipt({...receipt,verifiedAt:f.timestamp(7)}));
  assert.throws(() => f.validateReceipt({...receipt,evidence:{...receipt.evidence,originalJournalSha256:sha256('other')}}));
  for (const witness of [{...f.witness,phase:'closed'}, {...f.witness,epoch:epoch+1}, {...f.witness,cutoff:{epoch}},
    {...f.witness,activeDeployment:'dpl_Unrelated'}, {...f.witness,effectiveUser:'postgres'},
    {...f.witness,observedAt:f.timestamp(-6)}, {...f.witness,observedAt:f.timestamp(1)}]) {
    assert.throws(() => validateStageRetirementWitness(f.plan,witness,f.now));
  }
});

test('a later Stage with the same archive preserves the retired round and uses its own current window', t => {
  const f = fixture(t);
  const receipt = f.receipt();
  const nextRelease = 'deadbeef';
  const nextWindow: WindowRecord = {...f.archive,releaseId:nextRelease,leaseReference:'replacement-stage-approval',
    action:'open',status:'OPEN',requestedAt:f.timestamp(50),observedAt:f.timestamp(51)};
  saveWindow(f.directory,nextWindow);
  f.write(nextRelease+'-stage-fallback.json',{...f.journal,releaseId:nextRelease,
    archiveSha256:f.artifact.archiveSha256,inputSha256:sha256('replacement-stage-input'),
    leaseReference:nextWindow.leaseReference,status:'REQUESTED'});
  const originalFiles = f.snapshot();
  assert.doesNotThrow(() => f.validateReceipt(receipt,f.now + 60*60_000));
  assert.deepEqual(f.snapshot(),originalFiles);
});

test('the earlier-intent gate admits only the exact retired fallback for a different release', t => {
  const f = fixture(t);
  const next = {...f.stagePermit,releaseId:'deadbeef',lease:f.lease};
  const nextSigner = signer('current-stage',['stage-fallback']);
  const candidate = fileURLToPath(new URL('../',import.meta.url));
  const host = retirementHost(f,nextSigner.authority);
  const newPermit = readPermit(nextSigner.seal(next),provider,host.authorities,f.now).plan;
  assert.throws(() => readPermit(f.stageSigner.seal(next),provider,host.authorities,f.now),/AUTHORITY_UNKNOWN/);
  assert.throws(() => readPermit(f.retirementSigner.seal(next),provider,host.authorities,f.now),/AUTHORITY_OPERATION_MISMATCH/);
  const check = (plan: Permit = newPermit) => checkEarlierIntents(f.directory,plan,host,candidate);
  const receipt = f.receipt();
  const receiptPath = stageRetirementReceiptPath(f.directory,releaseId);
  const saveReceipt = (value: unknown) => writeFileSync(receiptPath,JSON.stringify(value)+'\n');
  writeFileSync(receiptPath+'.pending-999-deadbeef',JSON.stringify(receipt)+'\n');
  assert.throws(() => check(),/UNRECONCILED_HOST_INTENT/);
  saveReceipt(receipt);
  assert.doesNotThrow(() => check());
  assert.throws(() => check(f.stagePermit),/UNRECONCILED_HOST_INTENT/);
  saveWindow(f.directory,{...f.archive,releaseId:next.releaseId,leaseReference:next.lease.reference,
    status:'OPEN',action:'open',requestedAt:f.timestamp(-1),observedAt:f.timestamp(0)});
  const originalFiles = f.snapshot();
  assert.throws(() => assertStageRoundNotRetired(f.directory,releaseId,host,candidate),/STAGE_RETIREMENT_ROUND_CLOSED/);
  assert.doesNotThrow(() => assertStageRoundNotRetired(f.directory,next.releaseId,host,candidate));
  assert.deepEqual(f.snapshot(),originalFiles);
  saveReceipt({...receipt,evidence:{...receipt.evidence,originalJournalSha256:sha256('other-fallback-journal')}});
  assert.throws(() => check(),/STAGE_RETIREMENT_RECEIPT_EVIDENCE_CHANGED/);
  saveReceipt(receipt);
  const foreignRelease = 'deadbeee';
  f.write(foreignRelease+'-stage-fallback.json',{...f.journal,releaseId:foreignRelease});
  writeFileSync(stageRetirementReceiptPath(f.directory,foreignRelease),JSON.stringify(receipt)+'\n');
  assert.throws(() => check(),/STAGE_RETIREMENT_RECEIPT_INVALID/);
});

test('a historical Stage key without assignment-window permission cannot authenticate abort', t => {
  const f = fixture(t);
  const read = (ref: EvidenceFile) => readFileSync(ref.file);
  assert.doesNotThrow(() => f.original());
  const stageOnly = {...f.stageSigner.authority,operations:['stage-fallback','stage-primary']};
  assert.throws(() => readOriginalPartialStage(f.directory,f.plan,[stageOnly],read,f.now),/ASSIGNMENT|ABORT|AUTHORITY/);
});

test('a retirement key cannot alias a current or historical Stage authority', t => {
  const f = fixture(t);
  const dedicated = f.retirementSigner.authority;
  const nextStage = signer('current-stage',['stage-fallback']).authority;
  const historical = [f.stageSigner.authority];
  const authorized = f.authorize();
  assert.doesNotThrow(() => assertDistinctStageRetirementAuthority(authorized,[dedicated,nextStage],historical));
  const liveAlias = {...nextStage,publicKeyPem:dedicated.publicKeyPem};
  assert.throws(() => assertDistinctStageRetirementAuthority(authorized,[dedicated,liveAlias],historical),
    /DEDICATED_STAGE_RETIREMENT_AUTHORITY_REQUIRED/);
  const oldAlias = {...f.stageSigner.authority,publicKeyPem:dedicated.publicKeyPem};
  assert.throws(() => assertDistinctStageRetirementAuthority(authorized,[dedicated,nextStage],[oldAlias]),
    /DEDICATED_STAGE_RETIREMENT_AUTHORITY_REQUIRED/);
});

test('receipt publication ignores stale pending files, commits exact bytes once and cleans up after a duplicate', t => {
  const f = fixture(t);
  const file = stageRetirementReceiptPath(f.directory,releaseId);
  const pending = file+'.pending-999-deadbeef';
  const receipt = f.receipt();
  writeFileSync(pending,JSON.stringify(receipt)+'\n',{flag:'wx'});
  const originalFiles = f.snapshot();
  assert.throws(() => readFileSync(file),{code:'ENOENT'});
  publishStageRetirementReceipt(file,receipt);
  assert.equal(readFileSync(file,'utf8'),JSON.stringify(receipt)+'\n');
  const published = f.snapshot();
  assert.deepEqual(Object.keys(published),[...Object.keys(originalFiles),releaseId+'-stage-retirement.json'].sort());
  for (const [name, bytes] of Object.entries(originalFiles)) assert.deepEqual(published[name],bytes);
  assert.throws(() => publishStageRetirementReceipt(file,{...receipt,verifiedAt:f.timestamp(1)}),{code:'EEXIST'});
  assert.deepEqual(f.snapshot(),published);
});

function retirementHost(f: ReturnType<typeof fixture>, liveStage = signer('current-stage',['stage-fallback']).authority): Host {
  return {
    schema:'smartkpi.production-host.v1',provider,authorities:[liveStage,f.retirementSigner.authority],
    stageHistoryAuthorities:[f.stageSigner.authority],stateDirectory:f.directory,vercelPackageDirectory:f.directory,
    vercelEntrySha256:sha256('fixture-vercel-entry'),vercelPackageSha256:sha256('fixture-vercel-package'),
    releaseTrustFile:join(f.directory,'fixture-trust.json'),packagingWorkflow:'.github/workflows/verify.yml',
  };
}

function retirementProvider(f: ReturnType<typeof fixture>, options: {
  assignment?: boolean[]; canonical?: string[]; healthy?: boolean; protected?: boolean;
} = {}) {
  const calls: string[] = [];
  const lock = join(f.directory,'production-release-host.lock');
  const incumbentDetail = {id:predecessor.deployment,url:'incumbent.vercel.app',target:'production',
    readyState:'READY',projectId:provider.project,createdAt:Date.parse(f.timestamp(-90)),
    meta:{smartkpiCandidate:predecessor.candidate}};
  const fallbackDetail = {id:fallback.deployment,url:f.journal.host,target:'production',
    readyState:'READY',projectId:provider.project,regions:[provider.region],createdAt:Date.parse(f.journal.requestedAt),
    meta:{smartkpiObservation:f.journal.nonce,smartkpiCandidate:fallback.candidate,smartkpiPairSlot:'fallback',
      smartkpiArchiveSha256:f.artifact.archiveSha256,smartkpiNormalizedInputSha256:f.artifact.inputSha256,
      smartkpiPackagingRun:f.packaging.run,smartkpiPackagingArtifact:String(f.packaging.artifactId)}};
  const otherCanonical = {...incumbentDetail,id:'dpl_UnexpectedCanonical'};
  let projectReads = 0;
  let aliasReads = 0;
  const checkLock = () => {
    const record = JSON.parse(readFileSync(lock,'utf8'));
    assert.equal(record.releaseId,releaseId);
    assert.equal(record.operation,'retire-partial-stage');
    assert.equal(record.process,process.pid);
  };
  const cli = Object.assign((args: string[]) => {
    checkLock();
    if (args[0] === 'promote') {
      assert.deepEqual(args,['promote','status',provider.projectName,'--timeout=20s','--non-interactive']);
      calls.push('promotion-status');
      return {out:'> No deployment promotion in progress for '+provider.projectName+'.',
        err:'Vercel CLI 66.0.0\n> Checking promotion status of '+provider.projectName+'…'};
    }
    assert.equal(args.length,3);
    assert.equal(args[0],'api');
    assert.equal(args[2],'--raw');
    const path = new URL(args[1],'https://api.vercel.com');
    assert.equal(path.searchParams.get('teamId'),provider.teamId);
    calls.push(path.pathname);
    let out: unknown;
    switch (path.pathname) {
      case '/v9/projects/'+provider.project:
        out = {id:provider.project,name:provider.projectName,accountId:provider.teamId,link:null,
          autoAssignCustomDomains:options.assignment?.[projectReads++] ?? true,
          ssoProtection:{deploymentType:'all_except_custom_domains'},targets:{production:{id:predecessor.deployment}}};
        break;
      case '/v4/aliases/'+provider.domain:
        out = {alias:provider.domain,projectId:provider.project,deploymentId:options.canonical?.[aliasReads++] ?? predecessor.deployment};
        break;
      case '/v13/deployments/'+predecessor.deployment: out = incumbentDetail; break;
      case '/v13/deployments/'+fallback.deployment: out = fallbackDetail; break;
      case '/v13/deployments/'+otherCanonical.id: out = otherCanonical; break;
      case '/v6/deployments':
        assert.equal(path.searchParams.get('projectId'),provider.project);
        out = {deployments:[incumbentDetail,fallbackDetail],pagination:{next:null}};
        break;
      default: assert.fail('unexpected provider command: '+path.pathname);
    }
    return {out:JSON.stringify(out),err:''};
  },{version:'66.0.0'});
  const request = async (url: string, headers: Record<string,string> = {}) => {
    checkLock();
    assert.deepEqual(headers,{});
    calls.push('GET '+url);
    if (url === 'https://'+f.journal.host+'/api/health') {
      if (options.protected === false) return new Response(null,{status:200});
      return new Response(null,{status:302,headers:{location:'https://vercel.com/sso-api'}});
    }
    assert.ok(['https://'+provider.domain+'/api/health','https://'+provider.domain+'/api/ready'].includes(url));
    return Response.json({ok:options.healthy !== false,mode:'google'});
  };
  const connect = () => {
    checkLock();
    return {cli,request};
  };
  return {calls,connect,lock};
}

test('retirement operation brackets scoped GETs with two readbacks and publishes exactly once under its lock', async t => {
  const f = fixture(t);
  const host = retirementHost(f);
  const candidate = fileURLToPath(new URL('../',import.meta.url));
  const {calls,connect,lock} = retirementProvider(f);
  const originals = f.snapshot();
  const result = await executeStageRetirement(host,f.directory,candidate,f.envelope,connect);
  const receiptFile = stageRetirementReceiptPath(f.directory,releaseId);
  assert.deepEqual(result,{status:'STAGE_RETIRED_UNBOUND',releaseId,deployment:fallback.deployment,receipt:receiptFile});
  assert.throws(() => readFileSync(lock),{code:'ENOENT'});
  const project = '/v9/projects/'+provider.project;
  assert.equal(calls.filter(call => call === project).length,2);
  for (const url of ['https://'+provider.domain+'/api/health','https://'+provider.domain+'/api/ready',
    'https://'+f.journal.host+'/api/health']) {
    const action = 'GET '+url;
    assert.equal(calls.filter(call => call === action).length,1);
    assert.ok(calls.indexOf(project) < calls.indexOf(action) && calls.indexOf(action) < calls.lastIndexOf(project));
  }
  f.validateReceipt(JSON.parse(readFileSync(receiptFile,'utf8')),Date.now());
  const published = f.snapshot();
  assert.deepEqual(Object.keys(published),[...Object.keys(originals),releaseId+'-stage-retirement.json'].sort());
  for (const [name, bytes] of Object.entries(originals)) assert.deepEqual(published[name],bytes);
  const replay = await executeStageRetirement(host,f.directory,candidate,f.envelope,() => assert.fail('replay connected to provider'));
  assert.deepEqual(replay,result);
  assert.deepEqual(f.snapshot(),published);
});

test('retirement operation refuses before publication when assignment, routing, health or protection changes', async t => {
  const variants: Array<{options: Parameters<typeof retirementProvider>[1]; failure: RegExp}> = [
    {options:{assignment:[false]},failure:/SAFE_PROJECT_WINDOW_REQUIRED/},
    {options:{assignment:[true,false]},failure:/SAFE_PROJECT_WINDOW_REQUIRED/},
    {options:{canonical:[predecessor.deployment,'dpl_UnexpectedCanonical']},failure:/ACTUAL_CANONICAL_PREDECESSOR_OR_TARGET_MISMATCH/},
    {options:{healthy:false},failure:/CANONICAL_SMOKE_FAILED/},
    {options:{protected:false},failure:/STAGE_PROTECTION_WRONG/},
  ];
  for (const {options,failure} of variants) {
    const f = fixture(t);
    const host = retirementHost(f);
    const readback = retirementProvider(f,options);
    const candidate = fileURLToPath(new URL('../',import.meta.url));
    const original = f.snapshot();
    await assert.rejects(() => executeStageRetirement(host,f.directory,candidate,f.envelope,readback.connect),failure);
    assert.deepEqual(f.snapshot(),original);
  }
});

test('retirement operation cannot connect with an occupied lock or invalid witness bytes', async t => {
  const f = fixture(t);
  const host = retirementHost(f);
  const candidate = fileURLToPath(new URL('../',import.meta.url));
  const refuseConnection = () => assert.fail('retirement connected before validating lock and witness');
  const lock = f.write('production-release-host.lock',{pid:1234});
  const locked = f.snapshot();
  await assert.rejects(() => executeStageRetirement(host,f.directory,candidate,f.envelope,refuseConnection),{code:'EEXIST'});
  assert.deepEqual(f.snapshot(),locked);
  rmSync(lock.file);
  writeFileSync(f.plan.databaseWitness.file,JSON.stringify({...f.witness,epoch:epoch+1})+'\n');
  const withoutLock = f.snapshot();
  await assert.rejects(() => executeStageRetirement(host,f.directory,candidate,f.envelope,refuseConnection),/EVIDENCE_DIGEST_MISMATCH/);
  assert.deepEqual(f.snapshot(),withoutLock);
});

test('historical config accepts Stage authorities with optional window scope and rejects route or native scope', t => {
  const f = fixture(t);
  const host = retirementHost(f);
  const stageOnly = signer('older-stage',['stage-fallback','stage-primary']).authority;
  const stageAndWindow = f.stageSigner.authority;
  const history = [stageOnly,stageAndWindow];
  assert.deepEqual(historicalStageAuthorities({...host,stageHistoryAuthorities:history}),history);
  for (const operation of ['promote','rollback','native-close-primary','retire-partial-stage']) {
    const invalid = {...stageAndWindow,operations:[...stageAndWindow.operations,operation]};
    assert.throws(() => historicalStageAuthorities({...host,stageHistoryAuthorities:[stageOnly,invalid]}),
      /STAGE_HISTORY_AUTHORITY_REQUIRED/);
  }
  assert.throws(() => historicalStageAuthorities({...host,stageHistoryAuthorities:[
    {...stageAndWindow,operations:['assignment-window']},
  ]}),/STAGE_HISTORY_AUTHORITY_REQUIRED/);
});
