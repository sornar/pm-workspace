import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {assembleTrustedReleaseEvidence} from '../server/release-evidence.ts';
import {REQUIRED_PM_UAT_DIMENSIONS} from '../src/domain/release-acceptance.ts';

const candidate='a'.repeat(40),NOW=new Date().toISOString(),keys=generateKeyPairSync('ed25519');
const localChecks=['G1_SCOPE','G2_MANUAL_PREVIEW_CONFIRM','G3_UTF8_CSV','UNIT','KPI','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E','DEPENDENCIES'];
const g5Checks=['ALIAS','LIVE_SOURCE','BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE'];
const freshness=()=>({schema:'smartkpi.release-freshness-policy.v1',clockSkewSeconds:30,uatMaxAgeSeconds:3600,approvalMaxAgeSeconds:900,lintMaxAgeSeconds:3600,uatEnvironment:'demo-fixture',
 localCheckMaxAgeSeconds:Object.fromEntries(localChecks.map(name=>[name,3600])),g5CheckMaxAgeSeconds:Object.fromEntries(g5Checks.map(name=>[name,300])),
 target:{environment:'production',projectId:'project-fixture',alias:'fixture.invalid',buildRoot:'.',action:'promote'},rollbackMethod:'fixture-rehearsal'});
const publicKeyPem=keys.publicKey.export({format:'pem',type:'spki'}).toString();
const pmChecks=REQUIRED_PM_UAT_DIMENSIONS.map(dimension=>'PM_UAT/'+dimension);
const base={schema:'smartkpi.release-receipt.v2',candidateSha:candidate,issuedAt:NOW,evidenceReference:'fixture:receipt'};
const uat={candidateSha:candidate,pmMemberId:'pm-fixture',environment:'demo-fixture',signedAt:NOW,signedEvidenceReference:'fixture:uat',checks:REQUIRED_PM_UAT_DIMENSIONS.map(dimension=>({dimension,result:'PASS',evidenceReference:'fixture:'+dimension}))};
const authority=(keyId:string,memberId:string,pem:string,checks:string[])=>({keyId,memberId,publicKeyPem:pem,checks});
const policy=(authorities:unknown[])=>({schema:'smartkpi.release-trust.v1',candidateSha:candidate,accountablePmMemberId:'pm-fixture',freshness:freshness(),authorities});
const signed=(payload:unknown,keyId:string)=>{const text=JSON.stringify(payload);return {keyId,payload:text,signature:sign(null,Buffer.from(text),keys.privateKey).toString('base64')}};
const assemble=(trust:unknown,envelope:unknown)=>assembleTrustedReleaseEvidence(candidate,{schema:'smartkpi.release-bundle.v1',receipts:[envelope]},trust);

test('CD-04 rejects one public key mapped to different members even after keyId relabeling',()=>{
 const trust=policy([
  authority('limited','operator-fixture',publicKeyPem,['LOCAL/UNIT']),
  authority('accountable','pm-fixture',publicKeyPem.replace(/\n/g,'\r\n'),pmChecks),
 ]);
 const envelope=signed({...base,kind:'pm-uat',uat},'limited');
 for(const candidateEnvelope of [envelope,{...envelope,keyId:'accountable'}]){
  const result=assemble(trust,candidateEnvelope);
  assert.equal(result.pass,false);
  assert.deepEqual(result.reasons,['TRUST_KEY_DUPLICATE']);
  assert.deepEqual(result.rows,[]);
 }
});

test('CD-04 rejects one public key reused for different grants even for the same member',()=>{
 const trust=policy([
  authority('limited','pm-fixture',publicKeyPem,['LOCAL/UNIT']),
  authority('approval','pm-fixture',publicKeyPem,['PRODUCTION/EXACT_APPROVAL']),
 ]);
 const envelope=signed({...base,kind:'checks',checks:[{stage:'PRODUCTION',check:'EXACT_APPROVAL',status:'PASS',observedAt:NOW,evidenceReference:'fixture:approval'}]},'limited');
 for(const candidateEnvelope of [envelope,{...envelope,keyId:'approval'}]){
  const result=assemble(trust,candidateEnvelope);
  assert.equal(result.pass,false);
  assert.deepEqual(result.reasons,['TRUST_KEY_DUPLICATE']);
  assert.deepEqual(result.rows,[]);
 }
});

test('CD-04 permits distinct public keys with independently assigned members and grants',()=>{
 const other=generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'}).toString();
 const trust=policy([
  authority('limited','operator-fixture',other,['LOCAL/UNIT']),
  authority('accountable','pm-fixture',publicKeyPem,pmChecks),
 ]);
 const result=assemble(trust,signed({...base,kind:'pm-uat',uat},'accountable'));
 assert.equal(result.pass,true,JSON.stringify(result.reasons));
 assert.equal(result.rows.length,REQUIRED_PM_UAT_DIMENSIONS.length);
});
