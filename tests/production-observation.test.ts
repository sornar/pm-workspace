import test from 'node:test';
import assert from 'node:assert/strict';
import {parseFreshnessPolicy} from '../server/release-freshness.ts';
const observer=await import('../server/production-observation.ts').catch(()=>null);

const SHA='a'.repeat(40), NOW=Date.parse('2026-10-30T08:00:00Z');
const localChecks=['G1_SCOPE','G2_MANUAL_PREVIEW_CONFIRM','G3_UTF8_CSV','UNIT','KPI','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E','DEPENDENCIES'];
const g5Checks=['ALIAS','LIVE_SOURCE','BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE'];
const target={environment:'production',projectId:'project-fixture',alias:'fixture.invalid',buildRoot:'.',action:'promote'};
const rawPolicy=()=>({schema:'smartkpi.release-freshness-policy.v1',clockSkewSeconds:30,uatMaxAgeSeconds:3600,approvalMaxAgeSeconds:900,lintMaxAgeSeconds:3600,uatEnvironment:'demo-fixture',
 localCheckMaxAgeSeconds:Object.fromEntries(localChecks.map(name=>[name,3600])),g5CheckMaxAgeSeconds:Object.fromEntries(g5Checks.map(name=>[name,300])),target,rollbackMethod:'fixture-rehearsal'});
const identity=()=>({candidateSha:SHA,environment:'production',projectId:'project-fixture',alias:'fixture.invalid',buildRoot:'.',deploymentId:'deployment-fixture'});
const snapshot=()=>({initial:identity(),final:identity(),observations:g5Checks.map(check=>({check,status:'PASS',observedAt:'2026-10-30T07:59:00Z',identity:identity(),evidenceReference:'fixture:'+check,...(check==='ROLLBACK_SMOKE'?{method:'fixture-rehearsal'}:{})}))});
const validate=(value:unknown,start=NOW,end=NOW)=>{
 const policy=parseFreshnessPolicy(rawPolicy());assert.ok(policy);
 assert.ok(observer,'production observation module is required');return observer.validateProductionSnapshot(SHA,policy,value,start,end);
};

test('a coherent synthetic snapshot satisfies the pure contract without minting trusted rows',()=>{
 const result=validate(snapshot());assert.equal(result.pass,true,JSON.stringify(result.reasons));
 assert.equal('rows' in result,false);assert.equal('verified' in result,false);
});

test('missing, duplicate, unknown or failed production checks fail the snapshot',()=>{
 for(const mutate of [
  (s:ReturnType<typeof snapshot>)=>{s.observations.pop();},
  (s:ReturnType<typeof snapshot>)=>{s.observations.push(structuredClone(s.observations[0]));},
  (s:ReturnType<typeof snapshot>)=>{s.observations[0].check='UNKNOWN';},
  (s:ReturnType<typeof snapshot>)=>{s.observations[0].status='FAIL';},
 ]){const value=snapshot();mutate(value);assert.equal(validate(value).pass,false);}
});

test('mixed candidate, project, alias, deployment, root or rollback method fails',()=>{
 for(const mutate of [
  (s:ReturnType<typeof snapshot>)=>{s.observations[0].identity.candidateSha='b'.repeat(40);},
  (s:ReturnType<typeof snapshot>)=>{s.observations[1].identity.projectId='other-project';},
  (s:ReturnType<typeof snapshot>)=>{s.final.alias='changed.invalid';},
  (s:ReturnType<typeof snapshot>)=>{s.observations[2].identity.deploymentId='other-deployment';},
  (s:ReturnType<typeof snapshot>)=>{s.initial.buildRoot='other-root';},
  (s:ReturnType<typeof snapshot>)=>{s.observations[4].method='unapproved-method';},
 ]){const value=snapshot();mutate(value);assert.equal(validate(value).pass,false);}
});

test('stale, future or malformed observations and a backward clock fail',()=>{
 for(const time of ['2026-10-30T07:54:59Z','2026-10-30T08:00:31Z','not-a-time']){
  const value=snapshot();value.observations[0].observedAt=time;assert.equal(validate(value).pass,false,time);
 }
 assert.equal(validate(snapshot(),NOW,NOW-1).pass,false);
});

test('unavailable collector cannot be replaced by caller-supplied verified data',async()=>{
 assert.ok(observer,'production observation module is required');const result=await observer.collectProductionObservation();assert.equal(result.pass,false);
 assert.ok(result.reasons.includes('PRODUCTION_OBSERVER_UNAVAILABLE'));
 assert.equal('rows' in result,false);assert.equal('verified' in result,false);
});
test('observation age is checked at the end of the window and fake verified flags are rejected',()=>{
 const value=snapshot();value.observations[0].observedAt='2026-10-30T07:55:00Z';
 assert.equal(validate(value,NOW,NOW).pass,true);assert.equal(validate(value,NOW,NOW+1).pass,false);
 assert.equal(validate({...snapshot(),verified:true}).pass,false);
});
