// Offline planning only. Never dispatch, authorize, mint evidence or change a bill.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const verify = 35, packaged = verify + 30;
const limits = {primary:packaged, fallback:packaged, main:verify};
const reserve = verify;
const valid = x => Number.isSafeInteger(x) && x >= 0;

const queueStates=['in_progress','queued','waiting','requested','pending'];

// Do not treat the number of status buckets as the number of running jobs.
export function activeRunCount(queue) {
  if (!Array.isArray(queue) || queue.length!==queueStates.length ||
      !queueStates.every(state=>queue.some(entry=>entry?.status===state && valid(entry.count)))) return null;
  const total=queue.reduce((sum,row)=>sum+row.count,0);
  return valid(total)?total:null;
}

export function forecast(s, now = Date.now()) {
  const reasons = [];
  const asOf = Date.parse(s.asOf), cycle = Date.parse(s.cycle), reset = Date.parse(s.reset);
  const hours = (reset-cycle)/3600000;
  if (!(asOf >= cycle && asOf <= now && now-asOf <= 15*60000 && now < reset &&
      hours >= 28*24 && hours <= 31*24)) reasons.push('REFRESH_BILLING');
  if (s.freeBlockedOverage !== true) reasons.push('RECHECK_PLAN_AND_CAP');
  if (!/^[a-f0-9]{40}$/.test(s.candidate) || s.candidate !== s.expected) reasons.push('RECHECK_SHA');
  if (s.activeJobs !== 0 || s.unreconciledRuns !== 0 ||
      activeRunCount(s.queue)!==s.activeJobs) reasons.push('RECONCILE_RUNS');
  const jobs = Object.keys(limits);
  const validPlan = Array.isArray(s.remaining) && s.remaining.length > 0 &&
    new Set(s.remaining).size === s.remaining.length && s.remaining.every(j=>jobs.includes(j));
  if (!validPlan) reasons.push('RECHECK_MILESTONES');
  const remaining = validPlan ? s.remaining : jobs;
  if (jobs.length !== remaining.length && s.verifiedOmissions !== true) reasons.push('REVALIDATE_OMISSIONS');
  // Count each additional run once. A packaged run already includes Verify.
  // Missing counts leave a lower bound only, even when the known jobs fit.
  const countLimit = Math.floor(Number.MAX_SAFE_INTEGER / 25000000 / 2) - jobs.length - 1;
  const countOrZero = count => {
    if (valid(count) && count <= countLimit) return count;
    if (!reasons.includes('RECHECK_ADDITIONAL_RUNS')) reasons.push('RECHECK_ADDITIONAL_RUNS');
    return 0;
  };
  const extraVerify = countOrZero(s.extraVerifyOnlyRuns);
  const extraPackages = countOrZero(s.extraPackagedRuns);
  const slots = remaining.filter(j=>j !== 'main').length + extraPackages;
  const jobsMin = remaining.reduce((sum,j)=>sum+limits[j],0) + extraVerify*verify + extraPackages*packaged;
  // Keep elapsed runner minutes for scheduling. Public standard GitHub-hosted
  // jobs do not draw from a private compute allowance.
  const eligible=s.visibility==='public' && s.repositoryId===1421436081 &&
    s.standardHosted===true && s.runner==='ubuntu-latest' && s.plan==='Free' && s.actionsEnabled===true;
  if (!eligible) reasons.push('RECHECK_PUBLIC_RUNNER');
  if (s.securityReviewed!==true || s.fairUseReviewed!==true) reasons.push('REVIEW_PUBLIC_SAFETY');
  const concurrent=Math.min(2,remaining.length+extraVerify+extraPackages);
  if (!valid(s.freeSlots) || s.freeSlots<concurrent) reasons.push('REVIEW_CONCURRENCY');
  const minimum=jobsMin+reserve;
  // Conservative peak estimates for this repository. Keep accrued GB-hours separate.
  // Every Verify writes a receipt, including the reserved recovery run.
  const receipts = remaining.length + extraVerify + extraPackages + 1;
  const newBytes = slots * 24000000 + receipts * 1000000;
  const peak = valid(s.repoBytes) && valid(s.repoBytes+newBytes) ? s.repoBytes + newBytes : null;
  const peakWithShared=peak!==null && valid(s.sharedBytes) && valid(peak+s.sharedBytes) ? peak+s.sharedBytes : null;
  if (peakWithShared===null || peakWithShared>500000000 ||
      !Number.isFinite(s.storageGBHours) || s.storageGBHours<0 ||
      !(s.storageGBHours+peakWithShared/1e9*Math.ceil((reset-now)/3600000) <= .5*hours))
    reasons.push('RECHECK_SHARED_STORAGE');
  if (!valid(s.cacheBytes) || !valid(s.cacheGrowthBytes) ||
      s.cacheBytes+s.cacheGrowthBytes > 10000000000) reasons.push('RECHECK_CACHE');
  return {status:reasons.length?'RESOURCE_BLOCKED':'REVIEW_REQUIRED',reasons,
    remaining,jobsMin,reserve,minimum,concurrent,forecastComputeUSD:eligible?0:null,
    newBytes,peak,peakWithShared,dispatch:false};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input=JSON.parse(readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
  const plan=forecast(input);
  console.log(JSON.stringify(plan,null,2));
  if (plan.reasons.length) process.exitCode=2;
}
