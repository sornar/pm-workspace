import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateReleaseLintGate,evaluatePmUatGate,SMARTKPI_RELEASE_POLICY,type PmUatSignedEvidence} from '../src/domain/release-acceptance.ts';

test('Q14 release lint gate accepts legacy backlog only when it does not increase and scoped warnings are zero',()=>{
 assert.deepEqual(evaluateReleaseLintGate({errors:0,warnings:336,baselineWarnings:336,changedWarnings:0,releaseCriticalWarnings:0}),{
  pass:true,reasons:[]
 });
 assert.equal(evaluateReleaseLintGate({errors:0,warnings:335,baselineWarnings:336,changedWarnings:0,releaseCriticalWarnings:0}).pass,true);
});

test('Q14 release lint gate blocks errors, new warnings, changed-file warnings or release-critical warnings independently',()=>{
 for(const input of [
  {errors:1,warnings:336,baselineWarnings:336,changedWarnings:0,releaseCriticalWarnings:0},
  {errors:0,warnings:337,baselineWarnings:336,changedWarnings:0,releaseCriticalWarnings:0},
  {errors:0,warnings:336,baselineWarnings:336,changedWarnings:1,releaseCriticalWarnings:0},
  {errors:0,warnings:336,baselineWarnings:336,changedWarnings:0,releaseCriticalWarnings:1},
 ])assert.equal(evaluateReleaseLintGate(input).pass,false);
});

test('Q14 malformed lint evidence fails closed instead of coercing values',()=>{
 for(const input of [
  {errors:-1,warnings:336,baselineWarnings:336,changedWarnings:0,releaseCriticalWarnings:0},
  {errors:0,warnings:NaN,baselineWarnings:336,changedWarnings:0,releaseCriticalWarnings:0},
  {errors:0,warnings:336.5,baselineWarnings:336,changedWarnings:0,releaseCriticalWarnings:0},
 ])assert.throws(()=>evaluateReleaseLintGate(input),/lint|count|integer|evidence/i);
});

test('Q23 cloud execution stays an operational observation and is not an application release criterion',()=>{
 assert.equal(SMARTKPI_RELEASE_POLICY.cloudExecutionRequired,false);
 assert.equal(SMARTKPI_RELEASE_POLICY.pmUatRequired,true);
 assert.equal(SMARTKPI_RELEASE_POLICY.dependencyRemediationRequired,true);
 assert.equal(SMARTKPI_RELEASE_POLICY.productionAliasEvidenceRequired,true);
});

const SHA='a'.repeat(40);
const DIMENSIONS=['FULL_FUNCTIONAL','DESKTOP','MOBILE','TH','EN','REGRESSION','SECURITY'] as const;
const uat=():PmUatSignedEvidence=>({
 candidateSha:SHA,pmMemberId:'approved_pm',signedAt:'2026-10-14T17:00:00+07:00',
 signedEvidenceReference:'signed:uat-receipt',
 checks:DIMENSIONS.map(dimension=>({dimension,result:'PASS' as const,evidenceReference:'artifact:'+dimension})),
});
const trusted=()=>({frozenCandidateSha:SHA,accountablePmMemberIds:['approved_pm'],signedEvidenceVerified:true});

test('Q15 PM UAT rejects impossible Gregorian calendar dates and 24:00 while allowing leap day',()=>{
 for(const signedAt of [
  '2026-02-30T17:00:00+07:00',
  '2025-02-29T17:00:00+07:00',
  '2026-04-31T17:00:00+07:00',
  '2026-10-14T24:00:00+07:00',
 ])assert.equal(evaluatePmUatGate({...uat(),signedAt},trusted()).pass,false,signedAt);
 assert.equal(evaluatePmUatGate({...uat(),signedAt:'2024-02-29T17:00:00+07:00'},trusted()).pass,true);
});

test('Q15/Q16 require one verified PM-signed checklist bound to exactly the frozen release candidate',()=>{
 assert.deepEqual(evaluatePmUatGate(uat(),trusted()),{pass:true,reasons:[]});
 assert.equal(evaluatePmUatGate(null,trusted()).pass,false);
 assert.equal(evaluatePmUatGate(uat(),{...trusted(),signedEvidenceVerified:false}).pass,false);
 assert.equal(evaluatePmUatGate(uat(),{...trusted(),accountablePmMemberIds:['pm1','pm2']}).pass,false);
 assert.equal(evaluatePmUatGate({...uat(),pmMemberId:'different_pm'},trusted()).pass,false);
 assert.equal(evaluatePmUatGate({...uat(),candidateSha:'b'.repeat(40)},trusted()).pass,false);
 assert.equal(evaluatePmUatGate({...uat(),signedAt:'2026-10-14'},trusted()).pass,false);
 assert.equal(evaluatePmUatGate({...uat(),signedEvidenceReference:''},trusted()).pass,false);
 assert.equal(evaluatePmUatGate(uat(),{...trusted(),frozenCandidateSha:'not-frozen'}).pass,false);
});

test('Q16 each required UAT dimension independently blocks release when failed, absent or lacking evidence',()=>{
 for(const dimension of DIMENSIONS){
  const failed=uat();failed.checks=failed.checks.map(check=>check.dimension===dimension?{...check,result:'FAIL'}:check);
  assert.equal(evaluatePmUatGate(failed,trusted()).pass,false,dimension+' failed');
  const missing=uat();missing.checks=missing.checks.filter(check=>check.dimension!==dimension);
  assert.equal(evaluatePmUatGate(missing,trusted()).pass,false,dimension+' missing');
  const noProof=uat();noProof.checks=noProof.checks.map(check=>check.dimension===dimension?{...check,evidenceReference:''}:check);
  assert.equal(evaluatePmUatGate(noProof,trusted()).pass,false,dimension+' evidence missing');
 }
 const duplicate=uat();duplicate.checks=[...duplicate.checks,duplicate.checks[0]];
 assert.equal(evaluatePmUatGate(duplicate,trusted()).pass,false,'duplicate checklist row');
 const invalid=uat();invalid.checks=[...invalid.checks,{dimension:'UNREVIEWED' as typeof DIMENSIONS[number],result:'PASS',evidenceReference:'artifact:extra'}];
 assert.equal(evaluatePmUatGate(invalid,trusted()).pass,false,'unexpected checklist row');
});
