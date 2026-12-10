import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import * as policy from '../src/domain/release-acceptance.ts';
import {assembleTrustedReleaseEvidence} from '../server/release-evidence.ts';

const SHA='a'.repeat(40);
test('CD-04 an empty mandatory set never establishes release readiness',()=>{
 assert.equal(policy.evaluateReleaseEvidenceMatrix(SHA,[],[]).pass,false);
});
test('the immutable registry enforces G1-G6 and separates preflight from live evidence',()=>{
 const registry=(policy as Record<string,unknown>).MANDATORY_RELEASE_EVIDENCE as Array<{gate:string;stage:string;check:string}>;
 assert.ok(Array.isArray(registry)&&registry.length>0);
 assert.deepEqual([...new Set(registry.map(row=>row.gate))].sort(),['G1','G2','G3','G4','G5','G6']);
 for(const check of ['PROVENANCE','UNIT','KPI','LINT','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E','DEPENDENCIES'])
  assert.ok(registry.some(row=>row.stage==='LOCAL'&&row.check===check),check);
 assert.ok(registry.every(row=>row.stage!=='PM_UAT'));
 assert.ok(registry.some(row=>row.stage==='ACCEPTANCE'&&row.check==='BUSINESS_WORKFLOWS'));
 assert.deepEqual(registry.slice(policy.PREFLIGHT_RELEASE_EVIDENCE.length).map(row=>row.check),['ALIAS','LIVE_SOURCE','PRODUCTION_SMOKE']);
 for(const check of ['PROTECTED_PREVIEW','BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE','EXACT_APPROVAL'])
  assert.ok(policy.PREFLIGHT_RELEASE_EVIDENCE.some(row=>row.stage==='PRODUCTION'&&row.check===check),check);
 assert.equal(policy.PREFLIGHT_RELEASE_EVIDENCE.filter(row=>row.gate==='G6').length,5);
 assert.ok(Object.isFrozen(registry)&&registry.every(Object.isFrozen));
});
test('the stage gate retains the preview and all other preflight gates while awaiting exact Production observations',()=>{
 const staging=policy.STAGE_PREFLIGHT_RELEASE_EVIDENCE;
 assert.ok(Object.isFrozen(staging));
 assert.deepEqual(policy.PREFLIGHT_RELEASE_EVIDENCE.filter(row=>!staging.includes(row)).map(row=>row.check),
  ['BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE','EXACT_APPROVAL']);
 const stageRows:policy.ReleaseEvidenceRow[]=staging.map(({stage,check})=>({
  stage,check,candidateSha:SHA,status:'PASS',verified:true,evidenceReference:'fixture:'+check,
 }));
 assert.equal(policy.evaluateReleaseEvidenceMatrix(SHA,stageRows,staging).pass,true);
 assert.equal(policy.evaluateReleaseEvidenceMatrix(SHA,stageRows,policy.PREFLIGHT_RELEASE_EVIDENCE).pass,false);
 for(const name of ['PROVENANCE','VERIFY','PROTECTED_PREVIEW','ZERO_ADDITIONAL_COST']){
  const missing=stageRows.filter(row=>row.check!==name);
  const mismatched=stageRows.map(row=>row.check===name?{...row,candidateSha:'b'.repeat(40)}:row);
  assert.equal(policy.evaluateReleaseEvidenceMatrix(SHA,missing,staging).pass,false,name);
  assert.equal(policy.evaluateReleaseEvidenceMatrix(SHA,mismatched,staging).pass,false,name);
 }
});
const keys=generateKeyPairSync('ed25519');
const publicKeyPem=keys.publicKey.export({format:'pem',type:'spki'}).toString();
const root=(checks:string[])=>({
 schema:'smartkpi.release-trust.v1',candidateSha:SHA,
 authorities:[{keyId:'fixture',memberId:'pm-fixture',publicKeyPem,checks}],
});
const body=(extra:Record<string,unknown>={})=>({
 schema:'smartkpi.release-receipt.v1',candidateSha:SHA,issuedAt:'2026-10-23T18:55:00+07:00',
 evidenceReference:'fixture:receipt',...extra,
});
const envelope=(payload:unknown)=>{
 const text=JSON.stringify(payload);
 return {keyId:'fixture',payload:text,signature:sign(null,Buffer.from(text),keys.privateKey).toString('base64')};
};
const bundle=(receipts:unknown[])=>({schema:'smartkpi.release-bundle.v1',receipts});
const lint=()=>({errors:0,warnings:12,baselineWarnings:12,changedWarnings:0,releaseCriticalWarnings:0});
const observation=(stage:string,check:string,extra:Record<string,unknown>={})=>({
 stage,check,status:'PASS',evidenceReference:'fixture:'+check,...extra,
});
test('CD-04 raw PASS/verified booleans and self-supplied authorities cannot create trusted rows',()=>{
 const forged={...bundle([]),rows:[{stage:'LOCAL',check:'LINT',candidateSha:SHA,status:'PASS',verified:true}],
  authorities:root(['LOCAL/LINT']).authorities,signedEvidenceVerified:true};
 const result=assembleTrustedReleaseEvidence(SHA,forged,null);
 assert.equal(result.pass,false);
 assert.equal(result.rows.length,0);
});
test('pinned signatures admit lint and automated acceptance for the same candidate',()=>{
 const result=assembleTrustedReleaseEvidence(SHA,bundle([
  envelope(body({kind:'lint',lint:lint()})),
  envelope(body({kind:'checks',checks:[observation('ACCEPTANCE','BUSINESS_WORKFLOWS')]})),
 ]),root(['LOCAL/LINT','ACCEPTANCE/BUSINESS_WORKFLOWS']));
 assert.equal(result.pass,true,JSON.stringify(result.reasons));
 assert.equal(result.rows.length,2);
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
  [envelope(body({kind:'checks',checks:[{stage:'LOCAL',check:'PROVENANCE',status:'PASS',evidenceReference:'fake'}]}))],
  [good,good],[{...good,keyId:'unregistered'}],[{...good,signature:'not base64'}],
 ]){
  const result=assembleTrustedReleaseEvidence(SHA,bundle(receipts),root(['LOCAL/LINT','LOCAL/PROVENANCE']));
  assert.equal(result.pass,false);
 }
 const outside=assembleTrustedReleaseEvidence(SHA,bundle([good]),root(['LOCAL/UNIT']));
 assert.equal(outside.pass,false);
});
test('manual UAT cannot satisfy automated acceptance',()=>{
 const result=assembleTrustedReleaseEvidence(SHA,bundle([envelope(body({kind:'pm-uat'}))]),root(['ACCEPTANCE/BUSINESS_WORKFLOWS']));
 assert.equal(result.pass,false);
 assert.ok(result.reasons.includes('RECEIPT_KIND_UNSUPPORTED'));
 assert.deepEqual(result.rows,[]);
});
test('resource evidence requires a current provider observation and an authorized signer',()=>{
 const now=Date.now(),future=new Date(now+60_000).toISOString(),past=new Date(now-60_000).toISOString();
 const verifyResource=(issuedAt:string,validUntil:unknown,grants=['RESOURCE/VERCEL_HOBBY'])=>assembleTrustedReleaseEvidence(
  SHA,bundle([envelope(body({issuedAt,kind:'checks',checks:[observation('RESOURCE','VERCEL_HOBBY',{validUntil})]}))]),root(grants),
 );
 assert.equal(verifyResource(past,future).pass,true);
 assert.ok(verifyResource(past,undefined).reasons.includes('RESOURCE_EXPIRY_INVALID'));
 assert.ok(verifyResource(past,past).reasons.includes('RESOURCE_EVIDENCE_NOT_CURRENT'));
 assert.ok(verifyResource(future,future).reasons.includes('RESOURCE_EVIDENCE_NOT_CURRENT'));
 assert.ok(verifyResource(past,future,['RESOURCE/SUPABASE_FREE']).reasons.includes('CHECK_NOT_AUTHORIZED'));
});
test('CD-04 signed generic rows cannot bypass special lint, provenance or UAT validators',()=>{
 for(const [stage,check] of [['LOCAL','PROVENANCE'],['LOCAL','LINT'],['PM_UAT','FULL_FUNCTIONAL']]){
  const result=assembleTrustedReleaseEvidence(SHA,bundle([envelope(body({kind:'checks',checks:[{stage,check,status:'PASS',evidenceReference:'fixture:bypass'}]}))]),root([stage+'/'+check]));
  assert.equal(result.pass,false,stage+'/'+check);
 }
});
test('CD-04 signed known observations are candidate-bound; unknown/malformed rows and duplicate authority IDs fail',()=>{
 const observation=envelope(body({kind:'checks',checks:[{stage:'LOCAL',check:'UNIT',status:'PASS',evidenceReference:'fixture:unit'}]}));
 assert.equal(assembleTrustedReleaseEvidence(SHA,bundle([observation]),root(['LOCAL/UNIT'])).pass,true);
 for(const check of [{stage:'LOCAL',check:'UNREGISTERED',status:'PASS',evidenceReference:'fixture:bad'},
  {stage:'LOCAL',check:'UNIT',status:'SKIPPED',evidenceReference:'fixture:skip'},
  {stage:'LOCAL',check:'UNIT',status:'PASS',evidenceReference:''}]){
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
  const staging=run(['--stage-preflight']);assert.equal(staging.status,1,staging.stderr);
  const stage=JSON.parse(staging.stdout);
  assert.equal(stage.mode,'stage-preflight');
  assert.equal(stage.stageEvidenceReady,false);
  assert.equal(stage.readyToPromote,false);
  assert.equal(stage.releaseReady,false);
  assert.ok(stage.evidenceMatrix.reasons.includes('MISSING_EVIDENCE:PRODUCTION/PROTECTED_PREVIEW'));
  assert.ok(stage.evidenceMatrix.reasons.includes('MISSING_EVIDENCE:RESOURCE/ZERO_ADDITIONAL_COST'));
  assert.ok(stage.evidenceMatrix.reasons.includes('MISSING_EVIDENCE:HOSTED_CI/VERIFY'));
  assert.ok(!stage.evidenceMatrix.rows.some((row:{check:string})=>row.check==='BUILD_ROOT'));
  const preflight=run(['--preflight']);assert.equal(preflight.status,1,preflight.stderr);
  const before=JSON.parse(preflight.stdout);
  assert.equal(before.readyToPromote,false);assert.equal(before.releaseReady,false);
  assert.ok(before.evidenceMatrix.reasons.includes('MISSING_EVIDENCE:RESOURCE/ZERO_ADDITIONAL_COST'));
  assert.ok(before.evidenceMatrix.reasons.includes('MISSING_EVIDENCE:PRODUCTION/PROTECTED_PREVIEW'));
  assert.equal(before.evidenceMatrix.rows.some((row:{check:string})=>row.check==='ALIAS'),false);
  const audit=run(['--audit']);assert.equal(audit.status,0,audit.stderr);
  assert.equal(JSON.parse(audit.stdout).releaseReady,false);
  assert.equal(JSON.parse(audit.stdout).readyToPromote,false);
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
   ...registry.filter(row=>row.check!=='PROVENANCE'&&row.check!=='LINT'&&row.stage!=='HOSTED_CI').map(row=>
    envelope(body({candidateSha:candidate,kind:'checks',checks:[observation(row.stage,row.check,
     row.stage==='RESOURCE'?{validUntil:new Date(Date.now()+3_600_000).toISOString()}:undefined)]}))),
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
   const check=omitted.kind==='lint'?'LOCAL/LINT':omitted.checks[0].stage+'/'+omitted.checks[0].check;
   assert.ok(missingData.evidenceMatrix.reasons.includes('MISSING_EVIDENCE:'+check),check);
  }
  writeFileSync(bundleFile,JSON.stringify(bundle(receipts)));
  const injected=join(repo,'..trust.json');writeFileSync(injected,JSON.stringify({...root(grants),candidateSha:candidate}));
  const rejected=run(injected);assert.equal(rejected.status,1);
  assert.match(rejected.stderr,/TRUST_FILE_INSIDE_SOURCE_REJECTED/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
