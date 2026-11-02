import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {assembleTrustedReleaseEvidence} from '../server/release-evidence.ts';

const SHA='a'.repeat(40), NOW=Date.parse('2026-10-30T08:00:00Z');
const keys=generateKeyPairSync('ed25519');
const publicKeyPem=keys.publicKey.export({format:'pem',type:'spki'}).toString();
const target={environment:'production',projectId:'project-fixture',alias:'fixture.invalid',buildRoot:'.',action:'promote'};
const localChecks=['G1_SCOPE','G2_MANUAL_PREVIEW_CONFIRM','G3_UTF8_CSV','UNIT','KPI','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E','DEPENDENCIES'];
const g5Checks=['ALIAS','LIVE_SOURCE','BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE'];
const freshness=()=>({schema:'smartkpi.release-freshness-policy.v1',clockSkewSeconds:30,uatMaxAgeSeconds:3600,approvalMaxAgeSeconds:900,lintMaxAgeSeconds:3600,uatEnvironment:'demo-fixture',
 localCheckMaxAgeSeconds:Object.fromEntries(localChecks.map(name=>[name,3600])),
 g5CheckMaxAgeSeconds:Object.fromEntries(g5Checks.map(name=>[name,300])),target,rollbackMethod:'fixture-rehearsal'});
const policy=(checks:string[])=>({schema:'smartkpi.release-trust.v1',candidateSha:SHA,accountablePmMemberId:'pm-fixture',freshness:freshness(),
 authorities:[{keyId:'fixture',memberId:'pm-fixture',publicKeyPem,checks}]});
const envelope=(payload:unknown)=>{const text=JSON.stringify(payload);return {keyId:'fixture',payload:text,signature:sign(null,Buffer.from(text),keys.privateKey).toString('base64')};};
const bundle=(payload:unknown)=>({schema:'smartkpi.release-bundle.v1',receipts:[envelope(payload)]});
const body=(extra:Record<string,unknown>={})=>({schema:'smartkpi.release-receipt.v1',candidateSha:SHA,issuedAt:'2026-10-30T07:59:00Z',evidenceReference:'fixture:receipt',...extra});
const localRow={stage:'LOCAL',check:'UNIT',status:'PASS',evidenceReference:'fixture:unit'};
const productionRow={stage:'PRODUCTION',check:'ALIAS',status:'PASS',evidenceReference:'fixture:alias'};

test('legacy signed local receipt cannot satisfy enforced freshness',()=>{
 const result=assembleTrustedReleaseEvidence(SHA,bundle(body({kind:'checks',checks:[localRow]})),policy(['LOCAL/UNIT']),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,false);assert.deepEqual(result.rows,[]);
});

test('generic signed G5 PASS cannot create an accepted production row',()=>{
 const result=assembleTrustedReleaseEvidence(SHA,bundle(body({kind:'checks',checks:[productionRow]})),policy(['PRODUCTION/ALIAS']),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,false);assert.deepEqual(result.rows,[]);
});

test('missing host freshness policy cannot silently accept a legacy receipt',()=>{
 const {freshness:ignored,...legacy}=policy(['LOCAL/UNIT']);void ignored;
 const result=assembleTrustedReleaseEvidence(SHA,bundle(body({kind:'checks',checks:[localRow]})),legacy,{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,false);assert.deepEqual(result.rows,[]);
});
const bodyV2=(extra:Record<string,unknown>={})=>({...body(),schema:'smartkpi.release-receipt.v2',...extra});
const freshLocal={...localRow,observedAt:'2026-10-30T07:59:00Z'};

test('fresh v2 signed local observation can be accepted',()=>{
 const result=assembleTrustedReleaseEvidence(SHA,bundle(bodyV2({kind:'checks',checks:[freshLocal]})),policy(['LOCAL/UNIT']),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,true,JSON.stringify(result.reasons));
 assert.equal(result.rows.length,1);assert.equal(result.rows[0].status,'PASS');assert.equal(result.rows[0].verified,true);
});

test('generic signed v2 G5 claim cannot create production evidence',()=>{
 const row={...productionRow,observedAt:'2026-10-30T07:59:00Z'};
 const result=assembleTrustedReleaseEvidence(SHA,bundle(bodyV2({kind:'checks',checks:[row]})),policy(['PRODUCTION/ALIAS']),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,false);assert.deepEqual(result.rows,[]);
});
const dimensions=['FULL_FUNCTIONAL','DESKTOP','MOBILE','TH','EN','REGRESSION','SECURITY'];
const uat=()=>({candidateSha:SHA,pmMemberId:'pm-fixture',environment:'demo-fixture',signedAt:'2026-10-30T07:59:00Z',signedEvidenceReference:'fixture:uat',
 checks:dimensions.map(dimension=>({dimension,result:'PASS',evidenceReference:'fixture:'+dimension}))});
const uatGrants=dimensions.map(dimension=>'PM_UAT/'+dimension);

test('fresh PM UAT is bound to the approved UAT environment and all dimensions',()=>{
 const result=assembleTrustedReleaseEvidence(SHA,bundle(bodyV2({kind:'pm-uat',uat:uat()})),policy(uatGrants),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,true,JSON.stringify(result.reasons));assert.equal(result.rows.length,7);
 assert.ok(result.rows.every(row=>row.status==='PASS'&&row.verified));
});

test('a new signature does not refresh an expired PM sign-off',()=>{
 const stale={...uat(),signedAt:'2026-10-30T06:59:59Z'};
 const result=assembleTrustedReleaseEvidence(SHA,bundle(bodyV2({kind:'pm-uat',uat:stale})),policy(uatGrants),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,false);assert.deepEqual(result.rows,[]);
});

test('PM UAT rejects an unexpected environment, future sign-off or incomplete checklist',()=>{
 for(const change of [{environment:'different-env'},{signedAt:'2026-10-30T08:00:31Z'},{checks:uat().checks.slice(1)}]){
  const result=assembleTrustedReleaseEvidence(SHA,bundle(bodyV2({kind:'pm-uat',uat:{...uat(),...change}})),policy(uatGrants),{startMs:NOW,endMs:NOW});
  assert.equal(result.pass,false,JSON.stringify(change));assert.deepEqual(result.rows,[]);
 }
});

const approval=()=>({candidateSha:SHA,approverMemberId:'pm-fixture',target,signedAt:'2026-10-30T07:59:00Z',status:'APPROVED'});

test('signed exact approval is checked but cannot become G5 PASS without revocation observation',()=>{
 const result=assembleTrustedReleaseEvidence(SHA,bundle(bodyV2({kind:'approval',approval:approval()})),policy(['PRODUCTION/EXACT_APPROVAL']),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,true,JSON.stringify(result.reasons));
 assert.equal(result.rows.some(row=>row.stage==='PRODUCTION'),false);
 assert.equal(result.approval?.status,'PENDING_REVOCATION');
});

test('exact approval rejects wrong target, wrong approver, expired and future signatures',()=>{
 for(const change of [
  {target:{...target,alias:'other.invalid'}},{approverMemberId:'other-member'},
  {signedAt:'2026-10-30T07:44:59Z'},{signedAt:'2026-10-30T08:00:31Z'},
 ]){
  const result=assembleTrustedReleaseEvidence(SHA,bundle(bodyV2({kind:'approval',approval:{...approval(),...change}})),policy(['PRODUCTION/EXACT_APPROVAL']),{startMs:NOW,endMs:NOW});
  assert.equal(result.pass,false,JSON.stringify(change));assert.deepEqual(result.rows,[]);
 }
});
const freshnessModule=async()=>import('../server/release-freshness.ts').catch(()=>null);

test('freshness policy requires explicit complete protected limits and target',async()=>{
 const module=await freshnessModule();assert.ok(module,'freshness policy module is required');
 assert.ok(module.parseFreshnessPolicy(freshness()));
 const valid=freshness();
 const {UNIT:removed,...missingLocal}=valid.localCheckMaxAgeSeconds;void removed;
 const invalid=[null,{}, {...valid,schema:'legacy'}, {...valid,clockSkewSeconds:-1}, {...valid,uatMaxAgeSeconds:0},
  {...valid,approvalMaxAgeSeconds:Number.MAX_SAFE_INTEGER+1}, {...valid,lintMaxAgeSeconds:NaN},
  {...valid,uatEnvironment:''}, {...valid,localCheckMaxAgeSeconds:missingLocal},
  {...valid,g5CheckMaxAgeSeconds:{...valid.g5CheckMaxAgeSeconds,ALIAS:0}},
  {...valid,target:{...target,projectId:''}}, {...valid,rollbackMethod:''}];
 for(const value of invalid)assert.equal(module.parseFreshnessPolicy(value),null);
});

test('observation age uses observation time, with an inclusive maximum-age boundary',async()=>{
 const module=await freshnessModule();assert.ok(module,'freshness policy module is required');
 assert.equal(module.checkEvidenceTime('2026-10-30T07:00:00Z','2026-10-30T07:59:00Z',NOW,3600,30),null);
 assert.equal(module.checkEvidenceTime('2026-10-30T06:59:59.999Z','2026-10-30T07:59:00Z',NOW,3600,30),'EVIDENCE_EXPIRED');
});

test('future, malformed, impossible and out-of-order times fail without coercion',async()=>{
 const module=await freshnessModule();assert.ok(module,'freshness policy module is required');
 assert.equal(module.checkEvidenceTime('2026-10-30T08:00:30Z','2026-10-30T08:00:30Z',NOW,3600,30),null);
 assert.equal(module.checkEvidenceTime('2026-10-30T08:00:30.001Z','2026-10-30T08:00:30.001Z',NOW,3600,30),'EVIDENCE_TIME_FUTURE');
 assert.equal(module.checkEvidenceTime('2026-10-30T07:59:00Z','2026-10-30T07:58:29Z',NOW,3600,30),'EVIDENCE_TIME_ORDER');
 for(const observed of ['2026-02-30T00:00:00Z','2026-10-30','not-a-time'])
  assert.equal(module.checkEvidenceTime(observed,'2026-10-30T07:59:00Z',NOW,3600,30),'EVIDENCE_TIME_INVALID');
 assert.equal(module.checkEvidenceTime('2026-10-30T07:59:00Z','2026-10-30T07:59:00Z',NaN,3600,30),'EVIDENCE_TIME_INVALID');
});

test('verification rejects a backward or invalid host clock window',async()=>{
 const module=await freshnessModule();assert.ok(module,'freshness policy module is required');
 assert.equal(module.checkClockWindow(NOW,NOW),true);assert.equal(module.checkClockWindow(NOW,NOW+1),true);
 assert.equal(module.checkClockWindow(NOW,NOW-1),false);assert.equal(module.checkClockWindow(NaN,NOW),false);
});
test('signed UAT expiring during verification fails at the end of the clock window',()=>{
 const boundary={...uat(),signedAt:'2026-10-30T07:00:00Z'};
 const result=assembleTrustedReleaseEvidence(SHA,bundle(bodyV2({kind:'pm-uat',uat:boundary})),policy(uatGrants),{startMs:NOW,endMs:NOW+1});
 assert.equal(result.pass,false);assert.ok(result.reasons.includes('EVIDENCE_EXPIRED'));assert.deepEqual(result.rows,[]);
});

test('tampered v2 signature is rejected and cannot leave verified rows',()=>{
 const valid=bundle(bodyV2({kind:'checks',checks:[freshLocal]}));
 valid.receipts[0].payload+=' ';
 const result=assembleTrustedReleaseEvidence(SHA,valid,policy(['LOCAL/UNIT']),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,false);assert.ok(result.reasons.includes('SIGNATURE_NOT_VERIFIED'));assert.deepEqual(result.rows,[]);
});

test('an invalid signed approval discards earlier otherwise-valid rows atomically',()=>{
 const receipts=[envelope(bodyV2({kind:'checks',checks:[freshLocal]})),envelope(bodyV2({kind:'approval',approval:{...approval(),target:{...target,action:'other'}}}))];
 const result=assembleTrustedReleaseEvidence(SHA,{schema:'smartkpi.release-bundle.v1',receipts},policy(['LOCAL/UNIT','PRODUCTION/EXACT_APPROVAL']),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,false);assert.deepEqual(result.rows,[]);assert.equal(result.approval,undefined);
});
test('assembler captures the end time after checking signatures when only the verification start is supplied',()=>{
 const start=Date.now(),stamp=new Date(start-1000).toISOString();
 const payload=bodyV2({kind:'checks',issuedAt:stamp,checks:[{...freshLocal,observedAt:stamp}]});
 const result=assembleTrustedReleaseEvidence(SHA,bundle(payload),policy(['LOCAL/UNIT']),{startMs:start});
 assert.equal(result.pass,true,JSON.stringify(result.reasons));assert.equal(result.rows.length,1);
});
test('reissuing a local observation does not refresh its original observation time',()=>{
 const stale={...freshLocal,observedAt:'2026-10-30T06:59:59Z'};
 const result=assembleTrustedReleaseEvidence(SHA,bundle(bodyV2({kind:'checks',checks:[stale]})),policy(['LOCAL/UNIT']),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,false);assert.ok(result.reasons.includes('EVIDENCE_EXPIRED'));assert.deepEqual(result.rows,[]);
});

test('duplicate signed exact approvals fail atomically',()=>{
 const payload=bodyV2({kind:'approval',approval:approval()});
 const result=assembleTrustedReleaseEvidence(SHA,{schema:'smartkpi.release-bundle.v1',receipts:[envelope(payload),envelope(payload)]},policy(['PRODUCTION/EXACT_APPROVAL']),{startMs:NOW,endMs:NOW});
 assert.equal(result.pass,false);assert.ok(result.reasons.includes('DUPLICATE_EVIDENCE'));assert.deepEqual(result.rows,[]);assert.equal(result.approval,undefined);
});

test('timezone offsets are converted to the same instant before age comparison',async()=>{
 const module=await freshnessModule();assert.ok(module,'freshness policy module is required');
 assert.equal(module.checkEvidenceTime('2026-10-30T14:00:00+07:00','2026-10-30T15:00:00+07:00',NOW,3600,30),null);
 assert.equal(module.checkEvidenceTime('2026-10-30T13:59:59+07:00','2026-10-30T15:00:00+07:00',NOW,3600,30),'EVIDENCE_EXPIRED');
 assert.equal(module.checkEvidenceTime('2026-10-30T14:00:00+25:00','2026-10-30T15:00:00+07:00',NOW,3600,30),'EVIDENCE_TIME_INVALID');
});
