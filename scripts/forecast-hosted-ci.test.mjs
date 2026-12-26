import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activeRunCount,cacheReserve,forecast,forecastForCheckout,inspectWorkflowSource} from './forecast-hosted-ci.mjs';

const now = Date.parse('2026-12-15T01:10:00Z');
const queue=['queued','pending','waiting','requested','in_progress'].map(status=>({status,count:0}));
const known = {cycle:'2026-12-01T00:00:00Z',reset:'2027-01-01T00:00:00Z',asOf:new Date(now).toISOString(),
  visibility:'public',repositoryId:1421436081,plan:'Free',standardHosted:true,runner:'ubuntu-latest',
  freeBlockedOverage:true,actionsEnabled:true,securityReviewed:true,fairUseReviewed:true,freeSlots:2,
  extraVerifyOnlyRuns:0,extraPackagedRuns:0,remaining:['primary','fallback','main'],
  candidate:'d'.repeat(40),expected:'d'.repeat(40),activeJobs:0,unreconciledRuns:0,queue,
  repoBytes:231275455,sharedBytes:100000000,storageGBHours:28,cacheBytes:6949425359,cacheGrowthBytes:1500000000};
const run = patch => forecast({...known,...patch},now);

test('standard public Linux runners ignore old private minutes and never trigger work',()=>{
  for(const patch of [{},{linuxMinutes:1913},{linuxMinutes:2000,pendingMinutes:null}]){
    const plan=run(patch);
    assert.equal(plan.status,'REVIEW_REQUIRED');
    assert.equal(plan.dispatch,false);
    assert.equal(plan.minimum,200);
    assert.equal(plan.forecastComputeUSD,0);
    assert.equal(plan.peak,283275455);
    assert.equal(plan.peakWithShared,383275455);
    assert.equal(plan.concurrent,2);
  }
});

test('visibility drift, wrong project, runner, free plan or unverified security holds work',()=>{
  for(const patch of [{visibility:'private'},{visibility:null},{repositoryId:2},{standardHosted:false},
    {runner:'self-hosted'},{runner:'ubuntu-24.04-16core'},{plan:'Pro'},{actionsEnabled:null},
    {freeBlockedOverage:false},{fairUseReviewed:false},{securityReviewed:undefined}]){
    assert.equal(run(patch).status,'RESOURCE_BLOCKED');
    assert.equal(run(patch).dispatch,false);
  }
  assert.equal(run({runner:'self-hosted'}).forecastComputeUSD,null);
});

test('freshness, queue reconciliation and actual runner capacity are required',()=>{
  for(const patch of [{freeSlots:1},{freeSlots:null},{freeSlots:-1},{freeSlots:1.5},{activeJobs:1},
    {cycle:''},{reset:''},{asOf:new Date(now-900001).toISOString()},{asOf:new Date(now+1).toISOString()},
    {expected:'e'.repeat(40)},{unreconciledRuns:1},{remaining:['main','main']},{remaining:['main']},{remaining:[]}]){
    assert.equal(run(patch).status,'RESOURCE_BLOCKED',JSON.stringify(patch));
  }
  const plan=run({remaining:['main'],verifiedOmissions:true,freeSlots:1});
  assert.equal(plan.minimum,70);
  assert.equal(plan.concurrent,1);
  assert.equal(plan.status,'REVIEW_REQUIRED');
});

test('count extra work and retain a recovery receipt',()=>{
  const plan=run({extraVerifyOnlyRuns:1,extraPackagedRuns:1});
  assert.equal(plan.jobsMin,265);
  assert.equal(plan.minimum,300);
  assert.equal(plan.newBytes,78000000);
  assert.equal(plan.status,'REVIEW_REQUIRED');
  assert.equal(run({extraVerifyOnlyRuns:null,extraPackagedRuns:1}).minimum,265);
});
test('unknown storage, extra runs, overages and bad counts fail closed',()=>{
  for(const patch of [{extraVerifyOnlyRuns:null},{extraPackagedRuns:undefined},{extraVerifyOnlyRuns:-1},
    {extraPackagedRuns:1.5},{extraVerifyOnlyRuns:'0'},{extraPackagedRuns:Number.MAX_SAFE_INTEGER},
    {cacheGrowthBytes:null},{sharedBytes:null},{storageGBHours:371},{cacheGrowthBytes:3100000000},
    {repoBytes:348000001},{sharedBytes:216724546},{storageGBHours:-1}]){
    assert.equal(run(patch).status,'RESOURCE_BLOCKED',JSON.stringify(patch));
  }
});
test('peak and accrued storage are independent',()=>{
  const patch={remaining:['main'],verifiedOmissions:true,repoBytes:398000000};
  assert.equal(run(patch).peakWithShared,500000000);
  assert.equal(run(patch).status,'REVIEW_REQUIRED');
  assert.equal(run({...patch,repoBytes:398000001}).status,'RESOURCE_BLOCKED');
  assert.equal(run({...patch,storageGBHours:300}).status,'RESOURCE_BLOCKED');
  assert.equal(run({...patch,extraVerifyOnlyRuns:1}).status,'RESOURCE_BLOCKED');
});
test('five distinct nonnegative queue states are mandatory even for an idle repository',()=>{
  assert.equal(activeRunCount(queue),0);
  for(const invalid of [queue.slice(1),[...queue.slice(1),queue[1]],null,undefined,[null,...queue.slice(1)]]){
    assert.equal(activeRunCount(invalid),null);
    assert.ok(run({queue:invalid}).reasons.includes('RECONCILE_RUNS'));
  }
  const busy=[{status:'queued',count:2},...queue.slice(1)];
  assert.equal(activeRunCount(busy),2);
  assert.equal(run({queue:busy}).status,'RESOURCE_BLOCKED');
  assert.equal(run({queue:busy,activeJobs:2}).status,'RESOURCE_BLOCKED');
});

// No owner billing, private minutes or cross-repository counts are available.
const repoOnly={...known,scope:'public-repository',plan:null,freeBlockedOverage:null,freeSlots:null,
  sharedBytes:null,storageGBHours:null,extraVerifyOnlyRuns:1,repoBytes:41602,cacheBytes:8922980299,
  cacheGrowthBytes:1055814190,repository:{
    name:'sornar/pm-workspace',defaultBranch:'main',mainProtected:true,workflowId:387254580,
    workflowPath:'.github/workflows/verify.yml',workflowState:'active',candidate:known.candidate,
    workflows:['package-preview.yml','verify.yml'],
    pins:{
      verify:'726d729eccbedc36c3321f627f71e0d74dbe6f1ba4448143a3993ce6650bc2eb',
      packaging:'3d9648f346c68aefd13ab64f45e8f89c1ca3ffaf32ad01ddbed96c5f55fd41cc',
      writer:'a45290e3da37c61e6b99801cf6c851e5ffff126c7d7becc771cebc0f64659fe9',
      packager:'d8dcd017b4b6a6dba93baec15b590d13ece0c2ddac4678423a332eee02309a3b',
    },
    planCeiling:'Free',additionalUSD:0,mandatoryOnly:true,cacheLimitGB:10,cacheAccess:'observed',
    largestNpmBytes:146390321,largestCodeqlBytes:136792859,
  }};
const publicRun=(patch={},details={})=>forecast({...repoOnly,...patch,repository:{...repoOnly.repository,...details}},now);

test('public repository evidence prices the exact standard workflow without claiming account capacity',()=>{
  const p=publicRun({linuxMinutes:2000});
  assert.deepEqual(p.reasons,[]);
  assert.equal(p.status,'REVIEW_REQUIRED');
  assert.equal(p.forecastComputeUSD,0);
  assert.equal(p.minimum,235);
  assert.equal(p.peak,53041602);
  assert.equal(p.peakWithShared,null);
  assert.equal(p.cachePeak,9978794489);
  assert.equal(p.concurrent,1);
  assert.equal(p.dispatch,false);
  assert.equal(publicRun({}, {cacheLimitGB:null,cacheAccess:'payment-method-required'}).status,'REVIEW_REQUIRED');
  assert.equal(forecast({...repoOnly,scope:undefined},now).status,'RESOURCE_BLOCKED');
});

test('repository rules require reviewed identity, explicit zero cost policy and exact workflow pins',()=>{
  for(const details of [{name:'other/repo'},{defaultBranch:'dev'},{mainProtected:false},{workflowId:1},
    {workflowState:'disabled_manually'},{workflowPath:'.github/workflows/other.yml'},{candidate:'a'.repeat(40)},
    {workflows:['package-preview.yml','verify.yml','extra.yml']},{pins:null},
    ...Object.keys(repoOnly.repository.pins).map(k=>({pins:{...repoOnly.repository.pins,[k]:'0'.repeat(64)}})),
    {planCeiling:'Pro'},{additionalUSD:1},{additionalUSD:null},{cacheLimitGB:11},{cacheLimitGB:null},
    {cacheLimitGB:null,cacheAccess:'forbidden'},{cacheAccess:'forbidden'},{cacheAccess:undefined},
    {cacheAccess:'payment-method-required'},{mandatoryOnly:false},{largestNpmBytes:0},{largestCodeqlBytes:null}]){
    assert.equal(publicRun({},details).status,'RESOURCE_BLOCKED',JSON.stringify(details));
  }
  assert.equal(forecast({...repoOnly,repository:null},now).status,'RESOURCE_BLOCKED');
});

test('public mode cannot mask contrary evidence, stale observations, nonstandard runners, runs or storage pressure',()=>{
  for(const patch of [{plan:'Pro'},{freeBlockedOverage:false},{scope:'new'},{freeSlots:0},{freeSlots:-1},
    {storageGBHours:372},{sharedBytes:490000000},{visibility:'private'},{repositoryId:3},{actionsEnabled:false},
    {standardHosted:false},{runner:'self-hosted'},{securityReviewed:false},{fairUseReviewed:false},
    {expected:'c'.repeat(40)},{candidate:'x',expected:'x'},{asOf:new Date(now-900001).toISOString()},
    {queue:queue.slice(1)},{queue:[null,...queue.slice(1)]},{queue:[{status:'queued',count:1},...queue.slice(1)]},
    {unreconciledRuns:1},{activeJobs:1},{repoBytes:null},{repoBytes:447000001},{repoBytes:-1},
    {cacheBytes:null},{cacheGrowthBytes:0},{cacheGrowthBytes:1055814189},{cacheGrowthBytes:1077019702},
    {remaining:['main']},{extraPackagedRuns:null},{extraVerifyOnlyRuns:5}]){
    const p=publicRun(patch);
    assert.equal(p.status,'RESOURCE_BLOCKED',JSON.stringify(patch));
    assert.equal(p.dispatch,false);
  }
  assert.equal(publicRun({cacheGrowthBytes:1077019701,repoBytes:447000000}).status,'REVIEW_REQUIRED');
  assert.equal(publicRun({remaining:['main'],verifiedOmissions:true,extraVerifyOnlyRuns:0}).status,'REVIEW_REQUIRED');
});

test('public planning leaves private meters unavailable and enforces cache and recovery bounds',()=>{
  assert.equal(publicRun({cycle:null,reset:null}).status,'REVIEW_REQUIRED');
  assert.equal(publicRun({cycle:null,reset:null,storageGBHours:10}).status,'RESOURCE_BLOCKED');
  assert.equal(publicRun({}, {cacheLimitGB:9}).status,'RESOURCE_BLOCKED');
  assert.equal(publicRun({sharedBytes:446958399}).status,'RESOURCE_BLOCKED');
  assert.equal(publicRun({sharedBytes:446958398}).peakWithShared,500000000);
  assert.equal(cacheReserve(5,146390321,136792859),1055814190);
  for(const n of [null,undefined,0,-1,1.5,'1',Number.MAX_SAFE_INTEGER]){
    assert.equal(cacheReserve(n,146390321,136792859),null);
    assert.equal(cacheReserve(5,n,136792859),null);
    assert.equal(cacheReserve(5,146390321,n),null);
  }
});

test('operator CLI refuses invalid revisions and snapshots without matching local Git objects',()=>{
  for (const invalid of ['HEAD','--help','../other',null,['0'.repeat(40)]])
    assert.throws(()=>inspectWorkflowSource(invalid),/Invalid candidate/);
  const p=forecastForCheckout(repoOnly,'./non-existent-object-store',now);
  assert.equal(p.status,'RESOURCE_BLOCKED');
  assert.equal(p.forecastComputeUSD,null);
  assert.equal(p.dispatch,false);
  assert.deepEqual(forecastForCheckout(known,'./non-existent-object-store',now),run({}));
});
