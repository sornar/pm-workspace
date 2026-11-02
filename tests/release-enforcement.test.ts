import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import * as policy from '../src/domain/release-acceptance.ts';
import {assembleTrustedReleaseEvidence} from '../server/release-evidence.ts';

const SHA='a'.repeat(40),NOW=new Date().toISOString();
const localChecks=['G1_SCOPE','G2_MANUAL_PREVIEW_CONFIRM','G3_UTF8_CSV','UNIT','KPI','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E','DEPENDENCIES'];
const g5Checks=['ALIAS','LIVE_SOURCE','BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE'];
const freshness=()=>({schema:'smartkpi.release-freshness-policy.v1',clockSkewSeconds:30,uatMaxAgeSeconds:3600,approvalMaxAgeSeconds:900,lintMaxAgeSeconds:3600,uatEnvironment:'demo-fixture',
 localCheckMaxAgeSeconds:Object.fromEntries(localChecks.map(name=>[name,3600])),g5CheckMaxAgeSeconds:Object.fromEntries(g5Checks.map(name=>[name,300])),
 target:{environment:'production',projectId:'project-fixture',alias:'fixture.invalid',buildRoot:'.',action:'promote'},rollbackMethod:'fixture-rehearsal'});
test('CD-04 an empty mandatory set never establishes release readiness',()=>{
 assert.equal(policy.evaluateReleaseEvidenceMatrix(SHA,[],[]).pass,false);
});
test('CD-04 the immutable registry covers G1-G5 and all enforced local checks',()=>{
 const registry=(policy as Record<string,unknown>).MANDATORY_RELEASE_EVIDENCE as Array<{gate:string;stage:string;check:string}>;
 assert.ok(Array.isArray(registry)&&registry.length>0);
 assert.deepEqual([...new Set(registry.map(row=>row.gate))].sort(),['G1','G2','G3','G4','G5']);
 for(const check of ['PROVENANCE','UNIT','KPI','LINT','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E','DEPENDENCIES'])
  assert.ok(registry.some(row=>row.stage==='LOCAL'&&row.check===check),check);
 assert.ok(Object.isFrozen(registry)&&registry.every(Object.isFrozen));
});
const keys=generateKeyPairSync('ed25519');
const publicKeyPem=keys.publicKey.export({format:'pem',type:'spki'}).toString();
const root=(checks:string[])=>({
 schema:'smartkpi.release-trust.v1',candidateSha:SHA,accountablePmMemberId:'pm-fixture',freshness:freshness(),
 authorities:[{keyId:'fixture',memberId:'pm-fixture',publicKeyPem,checks}],
});
const body=(extra:Record<string,unknown>={})=>({
 schema:'smartkpi.release-receipt.v2',candidateSha:SHA,issuedAt:NOW,observedAt:NOW,
 evidenceReference:'fixture:receipt',...extra,
});
const envelope=(payload:unknown)=>{
 const text=JSON.stringify(payload);
 return {keyId:'fixture',payload:text,signature:sign(null,Buffer.from(text),keys.privateKey).toString('base64')};
};
const bundle=(receipts:unknown[])=>({schema:'smartkpi.release-bundle.v1',receipts});
const lint=()=>({errors:0,warnings:12,baselineWarnings:12,changedWarnings:0,releaseCriticalWarnings:0});
const uat=()=>({
 candidateSha:SHA,pmMemberId:'pm-fixture',environment:'demo-fixture',signedAt:NOW,signedEvidenceReference:'fixture:pm-signed',
 checks:policy.REQUIRED_PM_UAT_DIMENSIONS.map(dimension=>({dimension,result:'PASS',evidenceReference:'fixture:'+dimension})),
});
test('CD-04 raw PASS/verified booleans and self-supplied authorities cannot create trusted rows',()=>{
 const forged={...bundle([]),rows:[{stage:'LOCAL',check:'LINT',candidateSha:SHA,status:'PASS',verified:true}],
  authorities:root(['LOCAL/LINT']).authorities,signedEvidenceVerified:true};
 const result=assembleTrustedReleaseEvidence(SHA,forged,null);
 assert.equal(result.pass,false);
 assert.equal(result.rows.length,0);
});
test('CD-04 valid pinned signatures invoke lint and accountable PM UAT gates',()=>{
 const result=assembleTrustedReleaseEvidence(SHA,bundle([
  envelope(body({kind:'lint',lint:lint()})),envelope(body({kind:'pm-uat',uat:uat()})),
 ]),root(['LOCAL/LINT',...policy.REQUIRED_PM_UAT_DIMENSIONS.map(x=>'PM_UAT/'+x)]));
 assert.equal(result.pass,true,JSON.stringify(result.reasons));
 assert.equal(result.rows.length,8);
 assert.ok(result.rows.every((r:{status:string;verified:boolean})=>r.status==='PASS'&&r.verified));
});
test('CD-04 lint warning growth and changed/critical warnings remain blocking after signature validation',()=>{
 for(const change of [{errors:1},{warnings:13},{changedWarnings:1},{releaseCriticalWarnings:1},{warnings:-1}]){
  const result=assembleTrustedReleaseEvidence(SHA,bundle([envelope(body({kind:'lint',lint:{...lint(),...change}}))]),root(['LOCAL/LINT']));
  assert.equal(result.pass,false,JSON.stringify(change));
 }
});
test('CD-04 forged, tampered, wrong-candidate, unauthorized and duplicated receipts fail closed',()=>{
 const good=envelope(body({kind:'lint',lint:lint()}));
 const bad=generateKeyPairSync('ed25519');
 const wrongKey={...good,signature:sign(null,Buffer.from(good.payload),bad.privateKey).toString('base64')};
 for(const receipts of [
  [wrongKey],[{...good,payload:good.payload.replace('"warnings":12','"warnings":0')}],
  [envelope(body({kind:'lint',candidateSha:'b'.repeat(40),lint:lint()}))],
  [envelope(body({kind:'checks',checks:[{stage:'LOCAL',check:'PROVENANCE',status:'PASS',observedAt:NOW,evidenceReference:'fake'}]}))],
  [good,good],[{...good,keyId:'unregistered'}],[{...good,signature:'not base64'}],
 ]){
  const result=assembleTrustedReleaseEvidence(SHA,bundle(receipts),root(['LOCAL/LINT','LOCAL/PROVENANCE']));
  assert.equal(result.pass,false);
 }
 const outside=assembleTrustedReleaseEvidence(SHA,bundle([good]),root(['LOCAL/UNIT']));
 assert.equal(outside.pass,false);
});
test('CD-04 PM UAT requires pinned accountable signer, exact SHA and every checklist dimension',()=>{
 const grants=policy.REQUIRED_PM_UAT_DIMENSIONS.map(x=>'PM_UAT/'+x);
 for(const changed of [
  {pmMemberId:'somebody-else'},{candidateSha:'b'.repeat(40)},{checks:uat().checks.slice(1)},
  {signedAt:'2026-02-30T00:00:00Z'},
 ]){
  assert.equal(assembleTrustedReleaseEvidence(SHA,bundle([envelope(body({kind:'pm-uat',uat:{...uat(),...changed}}))]),root(grants)).pass,false);
 }
 const wrongOwner={...root(grants),accountablePmMemberId:'another-pm'};
 assert.equal(assembleTrustedReleaseEvidence(SHA,bundle([envelope(body({kind:'pm-uat',uat:uat()}))]),wrongOwner).pass,false);
});
test('CD-04 signed generic rows cannot bypass special lint, provenance or UAT validators',()=>{
 for(const [stage,check] of [['LOCAL','PROVENANCE'],['LOCAL','LINT'],['PM_UAT','FULL_FUNCTIONAL'],['PRODUCTION','ALIAS']]){
  const result=assembleTrustedReleaseEvidence(SHA,bundle([envelope(body({kind:'checks',checks:[{stage,check,status:'PASS',observedAt:NOW,evidenceReference:'fixture:bypass'}]}))]),root([stage+'/'+check]));
  assert.equal(result.pass,false,stage+'/'+check);assert.ok(result.reasons.includes('SPECIAL_GATE_BYPASS_REJECTED'));
 }
});
test('CD-04 signed known observations are candidate-bound; unknown/malformed rows and duplicate authority IDs fail',()=>{
 const observation=envelope(body({kind:'checks',checks:[{stage:'LOCAL',check:'UNIT',status:'PASS',observedAt:NOW,evidenceReference:'fixture:unit'}]}));
 assert.equal(assembleTrustedReleaseEvidence(SHA,bundle([observation]),root(['LOCAL/UNIT'])).pass,true);
 for(const check of [{stage:'LOCAL',check:'UNREGISTERED',status:'PASS',observedAt:NOW,evidenceReference:'fixture:bad'},
  {stage:'LOCAL',check:'UNIT',status:'SKIPPED',evidenceReference:'fixture:skip'},
  {stage:'LOCAL',check:'UNIT',status:'PASS',observedAt:NOW,evidenceReference:''}]){
  assert.equal(assembleTrustedReleaseEvidence(SHA,bundle([envelope(body({kind:'checks',checks:[check]}))]),root(['LOCAL/UNIT','LOCAL/UNREGISTERED'])).pass,false);
 }
 const trust=root(['LOCAL/UNIT']);trust.authorities.push(trust.authorities[0]);
 assert.equal(assembleTrustedReleaseEvidence(SHA,bundle([observation]),trust).pass,false);
});
test('CD-04 enforced CLI exits nonzero for valid provenance with incomplete release evidence; audit is explicit',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-cd04-'));
 try{
  const repo=join(dir,'repo');mkdirSync(repo);
  const git=(args:string[])=>{
   const r=spawnSync('git',['-C',repo,...args],{encoding:'utf8'});
   assert.equal(r.status,0,r.stderr);return r.stdout.trim();
  };
  git(['init','--quiet']);
  writeFileSync(join(repo,'example.txt'),'fixture\n');
  git(['add','example.txt']);
  git(['-c','user.name=CD04 Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','synthetic fixture']);
  const commit=git(['rev-parse','HEAD']),tree=git(['rev-parse','HEAD^{tree}']);
  const hash=createHash('sha256').update('fixture\n').digest('hex');
  const manifest=join(dir,'manifest.json');
  writeFileSync(manifest,JSON.stringify({
   source:{candidateCommitSha:commit,candidateTreeSha:tree},selection:{selectedFiles:1,excludedFiles:0},
   fingerprints:{selectedSourceSha256:createHash('sha256').update('example.txt\0'+hash+'\n').digest('hex')},
   entries:[{path:'example.txt',selected:true,bytes:8,sha256:hash}],
  }));
  const run=(args:string[])=>spawnSync(process.execPath,['--experimental-strip-types',resolve('scripts/verify-release-evidence.ts'),manifest,repo,...args],{
   encoding:'utf8',env:{...process.env,SMARTKPI_RELEASE_TRUST_FILE:''},
  });
  const enforced=run([]);assert.equal(enforced.status,1,enforced.stderr);
  const output=JSON.parse(enforced.stdout);assert.equal(output.provenance.pass,true);
  assert.equal(output.releaseReady,false);assert.equal(output.mode,'enforce');
  const audit=run(['--audit']);assert.equal(audit.status,0,audit.stderr);
  assert.equal(JSON.parse(audit.stdout).releaseReady,false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('CD-04 signed fixtures require fresh CD-03 hosted observation and still reject missing evidence and in-source trust',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-cd04-complete-'));
 try{
  const repo=join(dir,'repo');mkdirSync(repo);
  const git=(args:string[])=>{
   const r=spawnSync('git',['-C',repo,...args],{encoding:'utf8'});
   assert.equal(r.status,0,r.stderr);return r.stdout.trim();
  };
  git(['init','--quiet']);
  writeFileSync(join(repo,'fixture.txt'),'fixture\n');
  git(['add','fixture.txt']);
  git(['-c','user.name=CD04 Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','synthetic fixture']);
  const candidate=git(['rev-parse','HEAD']),tree=git(['rev-parse','HEAD^{tree}']);
  const hash=createHash('sha256').update('fixture\n').digest('hex');
  const manifest=join(dir,'manifest.json');
  writeFileSync(manifest,JSON.stringify({
   source:{candidateCommitSha:candidate,candidateTreeSha:tree},selection:{selectedFiles:1,excludedFiles:0},
   fingerprints:{selectedSourceSha256:createHash('sha256').update('fixture.txt\0'+hash+'\n').digest('hex')},
   entries:[{path:'fixture.txt',selected:true,bytes:8,sha256:hash}],
  }));
  const registry=policy.MANDATORY_RELEASE_EVIDENCE;
  const grants=registry.filter(row=>row.check!=='PROVENANCE').map(row=>row.stage+'/'+row.check);
  const trustFile=join(dir,'host-trust.json'),bundleFile=join(dir,'bundle.json');
  writeFileSync(trustFile,JSON.stringify({...root(grants),candidateSha:candidate}));
  const receipts=[
   envelope(body({candidateSha:candidate,kind:'lint',lint:lint()})),
   envelope(body({candidateSha:candidate,kind:'pm-uat',uat:{...uat(),candidateSha:candidate}})),
   ...registry.filter(row=>row.stage==='LOCAL'&&row.check!=='PROVENANCE'&&row.check!=='LINT').map(row=>
    envelope(body({candidateSha:candidate,kind:'checks',checks:[{stage:row.stage,check:row.check,status:'PASS',observedAt:NOW,evidenceReference:'fixture:observation'}]}))),
  ];
  const run=(trustPath:string)=>spawnSync(process.execPath,['--experimental-strip-types',
   resolve('scripts/verify-release-evidence.ts'),manifest,repo,'--evidence',bundleFile],{
   encoding:'utf8',env:{...process.env,SMARTKPI_RELEASE_TRUST_FILE:trustPath},
  });
  writeFileSync(bundleFile,JSON.stringify(bundle(receipts)));
  const full=run(trustFile);assert.equal(full.status,1,full.stderr||full.stdout);
  const accepted=JSON.parse(full.stdout);
  assert.equal(accepted.releaseReady,false);assert.equal(accepted.trustedEvidence.pass,true);
  assert.equal(accepted.evidenceMatrix.rows.find((row:{stage:string})=>row.stage==='HOSTED_CI').status,'NOT_RUN');
  assert.equal(accepted.evidenceMatrix.rows.length,registry.length);
  assert.doesNotMatch(full.stdout,/BEGIN PUBLIC KEY|pm-fixture|fixture:pm-signed/);
  // The assembler is stage-separated: omitting each signed receipt leaves at least one mandatory gate open.
  for(let i=0;i<receipts.length;i++){
   writeFileSync(bundleFile,JSON.stringify(bundle(receipts.filter((_,index)=>index!==i))));
   const missing=run(trustFile);assert.equal(missing.status,1,'omitted receipt '+i);
   const missingData=JSON.parse(missing.stdout);assert.equal(missingData.releaseReady,false);
   const omitted=JSON.parse(receipts[i].payload);
   const check=omitted.kind==='lint'?'LOCAL/LINT':omitted.kind==='pm-uat'?'PM_UAT/FULL_FUNCTIONAL':omitted.checks[0].stage+'/'+omitted.checks[0].check;
   assert.ok(missingData.evidenceMatrix.reasons.includes('MISSING_EVIDENCE:'+check),check);
  }
  writeFileSync(bundleFile,JSON.stringify(bundle(receipts)));
  const injected=join(repo,'..trust.json');writeFileSync(injected,JSON.stringify({...root(grants),candidateSha:candidate}));
  const rejected=run(injected);assert.equal(rejected.status,1);
  assert.match(rejected.stderr,/TRUST_FILE_INSIDE_SOURCE_REJECTED/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
