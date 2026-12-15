import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activeRunCount,forecast} from './forecast-hosted-ci.mjs';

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
