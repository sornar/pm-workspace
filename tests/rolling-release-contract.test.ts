import test from 'node:test';
import assert from 'node:assert/strict';
import {collectProductionObservation} from '../server/production-observation.ts';
import {getHostedCiEvidence} from '../server/hosted-ci-provenance.ts';

const implementation=await import('../server/rolling-release-contract.ts').catch(()=>null);
const START=Date.parse('2026-10-30T08:00:00Z'),END=Date.parse('2026-10-30T08:00:10Z');
const checks=['BASE_SOURCE','CANARY_SOURCE','BASE_BUILD_ROOT','CANARY_BUILD_ROOT',
 'CROSS_VERSION_COMPATIBILITY','DB_COMPATIBILITY','ROLLBACK_SMOKE','LOCAL_GATES',
 'LINT','HOSTED_CI','PM_UAT','EXACT_APPROVAL','APPROVAL_REVOCATION'];

function scope(){return {
 teamId:'team-fixture',projectId:'project-fixture',environment:'production',alias:'fixture.invalid',action:'weighted-release',
 base:{deploymentId:'base-fixture',sourceSha:'a'.repeat(40),buildRoot:'apps/base'},
 canary:{deploymentId:'canary-fixture',sourceSha:'b'.repeat(40),buildRoot:'apps/canary'},
 rolloutId:'rollout-fixture',stageIndex:1,targetBasisPoints:1000,minCurrentBasisPoints:900,maxCurrentBasisPoints:1100,substate:'PAUSED',
};}
function context(){return {scope:scope(),currentBasisPoints:1000,startedAt:'2026-10-30T07:50:00Z',stageStartedAt:'2026-10-30T07:57:00Z'};}
function policy(){return {
 schema:'smartkpi.rollout-contract-policy.v1',scope:scope(),clockSkewSeconds:30,
 observationMaxAgeSeconds:120,maxRolloutAgeSeconds:1800,maxVerificationSeconds:120,
 checkMaxAgeSeconds:Object.fromEntries(checks.map(check=>[check,300])),
 metricPolicy:{name:'request-error-rate',baseMinSamples:100,canaryMinSamples:50,
  baseMaxErrorBasisPoints:100,canaryMaxErrorBasisPoints:200,minWindowSeconds:30,maxWindowSeconds:600,maxAgeSeconds:300},
};}
function snapshot(){return {
 initial:{state:'ACTIVE',linearShift:false,context:context(),observedAt:'2026-10-30T08:00:00Z'},
 final:{state:'ACTIVE',linearShift:false,context:context(),observedAt:'2026-10-30T08:00:10Z'},
 checks:checks.map(check=>({check,status:'PASS',observedAt:'2026-10-30T07:59:45Z',evidenceReference:'fixture:'+check,context:context()})),
 metrics:[
  {role:'base',name:'request-error-rate',deploymentId:'base-fixture',observedAt:'2026-10-30T07:59:50Z',windowStart:'2026-10-30T07:58:00Z',windowEnd:'2026-10-30T07:59:40Z',sampleCount:200,errorCount:2,evidenceReference:'fixture:base-metric',context:context()},
  {role:'canary',name:'request-error-rate',deploymentId:'canary-fixture',observedAt:'2026-10-30T07:59:50Z',windowStart:'2026-10-30T07:58:00Z',windowEnd:'2026-10-30T07:59:40Z',sampleCount:100,errorCount:2,evidenceReference:'fixture:canary-metric',context:context()},
 ],
};}
type Policy=ReturnType<typeof policy>;
type Snapshot=ReturnType<typeof snapshot>;
function evaluate(p:unknown=policy(),s:unknown=snapshot(),start=START,end=END){
 assert.ok(implementation,'ROLL-01 synthetic contract module is required');
 return implementation.evaluateSyntheticRolloutContract(p,s,start,end);
}
function rejects(mutate:(s:Snapshot,p:Policy)=>void){const s=snapshot(),p=policy();mutate(s,p);assert.equal(evaluate(p,s).contractValid,false);}

test('coherent synthetic weighted stage satisfies only the pure contract',async()=>{
 const p=policy(),s=snapshot(),before=JSON.stringify({p,s});
 const result=evaluate(p,s);
 assert.deepEqual(result,{contractValid:true,reasons:[]});
 assert.equal(JSON.stringify({p,s}),before);
 for(const key of ['verified','releaseReady','rows'])assert.equal(key in result,false);
 assert.equal(getHostedCiEvidence(result),null);
 const actual=await collectProductionObservation();assert.equal(actual.pass,false);
 assert.ok(actual.reasons.includes('PRODUCTION_OBSERVER_UNAVAILABLE'));
});

test('base, canary, target, root and rollout context must remain exact',()=>{
 for(const mutate of [
  (s:Snapshot)=>{s.initial.context.scope.base.deploymentId='other';},
  (s:Snapshot)=>{s.final.context.scope.canary.sourceSha='c'.repeat(40);},
  (s:Snapshot)=>{s.checks[0].context.scope.base.buildRoot='other';},
  (s:Snapshot)=>{s.checks[1].context.scope.projectId='other';},
  (s:Snapshot)=>{s.checks[2].context.scope.alias='other.invalid';},
  (s:Snapshot)=>{s.checks[3].context.scope.rolloutId='other';},
  (s:Snapshot)=>{s.checks[4].context.stageStartedAt='2026-10-30T07:56:00Z';},
  (s:Snapshot)=>{s.metrics[0].context.scope.action='other';},
 ])rejects(mutate);
 rejects((_s,p)=>{p.scope.base.deploymentId=p.scope.canary.deploymentId;});
 rejects((_s,p)=>{p.scope.canary.sourceSha='not-a-sha';});
 rejects((s,p)=>{
  const invalid='project'+String.fromCharCode(1);p.scope.projectId=invalid;
  for(const c of [s.initial.context,s.final.context,...s.checks.map(row=>row.context),...s.metrics.map(row=>row.context)])c.scope.projectId=invalid;
 });
});

test('stage, state, percentage, substate and linear shift must be consistent',()=>{
 for(const mutate of [
  (s:Snapshot)=>{s.initial.state='COMPLETED';},
  (s:Snapshot)=>{s.final.linearShift=true;},
  (s:Snapshot)=>{s.final.context.currentBasisPoints=1001;},
  (s:Snapshot)=>{s.checks[0].context.currentBasisPoints=1001;},
  (s:Snapshot)=>{s.initial.context.scope.stageIndex=2;},
  (s:Snapshot)=>{s.final.context.scope.substate='RUNNING';},
  (s:Snapshot)=>{s.final.context.scope.targetBasisPoints=1500;},
 ])rejects(mutate);
 rejects((_s,p)=>{p.scope.minCurrentBasisPoints=1101;});
 rejects((_s,p)=>{p.scope.targetBasisPoints=10001;});
});

test('the complete synthetic check set is unique, passing and policy-bound',()=>{
 for(const missing of ['CROSS_VERSION_COMPATIBILITY','DB_COMPATIBILITY','ROLLBACK_SMOKE','HOSTED_CI','PM_UAT','EXACT_APPROVAL','APPROVAL_REVOCATION'])
  rejects(s=>{s.checks=s.checks.filter(row=>row.check!==missing);});
 rejects(s=>{s.checks.push(structuredClone(s.checks[0]));});
 rejects(s=>{s.checks[0].check='UNKNOWN';});
 rejects(s=>{s.checks[1].status='FAIL';});
 rejects(s=>{s.checks[2].evidenceReference='';});
 rejects((_s,p)=>{delete p.checkMaxAgeSeconds.LINT;});
});

test('extra caller-supplied verified or release-ready flags cannot affect the contract',()=>{
 assert.equal(evaluate(policy(),{...snapshot(),verified:true}).contractValid,false);
 assert.equal(evaluate({...policy(),releaseReady:true},snapshot()).contractValid,false);
 rejects(s=>{Object.assign(s.checks[0],{verified:true});});
 rejects(s=>{Object.assign(s.metrics[0],{verified:true});});
});

test('freshness is checked at both boundaries and invalid clocks fail closed',()=>{
 rejects(s=>{s.checks[0].observedAt='2026-10-30T07:55:00Z';});
 rejects(s=>{s.checks[0].observedAt='2026-10-30T08:00:41Z';});
 rejects(s=>{s.checks[0].observedAt='2026-02-30T00:00:00Z';});
 rejects(s=>{s.initial.observedAt='2026-10-30T07:58:00Z';});
 rejects(s=>{s.final.observedAt='2026-10-30T07:59:59Z';});
 rejects(s=>{s.initial.context.startedAt='2026-10-30T06:00:00Z';});
 rejects(s=>{for(const c of [s.initial.context,s.final.context,...s.checks.map(row=>row.context),...s.metrics.map(row=>row.context)])c.stageStartedAt='2026-10-30T07:49:59Z';});
 rejects(s=>{for(const c of [s.initial.context,s.final.context,...s.checks.map(row=>row.context),...s.metrics.map(row=>row.context)])c.stageStartedAt='2026-10-30T08:00:31Z';});
 assert.equal(evaluate(policy(),snapshot(),END,START).contractValid,false);
 assert.equal(evaluate(policy(),snapshot(),START,END+120000).contractValid,false);
});

test('equivalent offset timestamps and inclusive metric thresholds are supported',()=>{
 const s=snapshot();s.checks[0].observedAt='2026-10-30T14:59:45+07:00';
 assert.equal(evaluate(policy(),s).contractValid,true);
});

test('metric roles, deployment IDs, thresholds and samples are validated',()=>{
 rejects(s=>{s.metrics.pop();});
 rejects(s=>{s.metrics[1].role='base';});
 rejects(s=>{s.metrics[0].deploymentId='canary-fixture';});
 rejects(s=>{s.metrics[0].name='other';});
 rejects(s=>{s.metrics[0].sampleCount=99;});
 rejects(s=>{s.metrics[0].errorCount=3;});
 rejects(s=>{s.metrics[1].errorCount=3;});
 rejects(s=>{s.metrics[1].sampleCount=Number.MAX_SAFE_INTEGER+1;});
 rejects(s=>{s.metrics[1].errorCount=-1;});
 rejects((_s,p)=>{p.metricPolicy.baseMaxErrorBasisPoints=10001;});
 rejects((s,p)=>{p.metricPolicy.name='latency';for(const row of s.metrics)row.name='latency';});
});

test('metric windows and observations must be coherent, fresh and in the rollout',()=>{
 rejects(s=>{s.metrics[0].windowStart='2026-10-30T07:59:50Z';});
 rejects(s=>{s.metrics[0].windowEnd='2026-10-30T08:00:30Z';});
 rejects(s=>{s.metrics[0].windowStart='2026-10-30T07:49:59Z';});
 rejects(s=>{s.metrics[0].windowStart='2026-10-30T07:56:00Z';});
 rejects(s=>{s.metrics[0].observedAt='2026-10-30T07:54:59Z';});
 rejects(s=>{s.metrics[0].windowStart='2026-10-30T07:59:30Z';});
 rejects(s=>{s.metrics[0].observedAt='2026-10-30T08:00:40Z';s.metrics[0].windowEnd='2026-10-30T08:01:00Z';});
});
