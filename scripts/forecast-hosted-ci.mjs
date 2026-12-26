// Offline planning only. Never dispatch, authorize, mint evidence or change a bill.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const verify = 35, packaged = verify + 30;
const limits = {primary:packaged, fallback:packaged, main:verify};
const reserve = verify;
const valid = x => Number.isSafeInteger(x) && x >= 0;

const queueStates=['in_progress','queued','waiting','requested','pending'];

// Reviewed raw Git blobs, independent of the snapshot and of the release signer.
// A change to either workflow or its receipt/packaging script needs a new review.
const reviewedPins = {
  verify:'726d729eccbedc36c3321f627f71e0d74dbe6f1ba4448143a3993ce6650bc2eb',
  packaging:'3d9648f346c68aefd13ab64f45e8f89c1ca3ffaf32ad01ddbed96c5f55fd41cc',
  writer:'a45290e3da37c61e6b99801cf6c851e5ffff126c7d7becc771cebc0f64659fe9',
  packager:'d8dcd017b4b6a6dba93baec15b590d13ece0c2ddac4678423a332eee02309a3b',
};
const files = {
  verify:'.github/workflows/verify.yml',
  packaging:'.github/workflows/package-preview.yml',
  writer:'scripts/write-ci-release-evidence.ts',
  packager:'scripts/package-preview.mjs',
};
const sha = value => typeof value==='string' && /^[a-f0-9]{40}$/.test(value);

// Read committed bytes only. Never check out or execute the candidate, use a shell,
// or honor a replacement ref. Disable lazy fetching on partial clones.
export function inspectWorkflowSource(candidate, cwd=process.cwd()) {
  if (!sha(candidate)) throw new Error('Invalid candidate');
  const read=(...args)=>execFileSync('git',['--no-replace-objects','--no-lazy-fetch',...args],
    {cwd,windowsHide:true,stdio:['ignore','pipe','ignore']});
  if (read('cat-file','-t',candidate).toString().trim()!=='commit') throw new Error('Expected commit');
  const workflows=read('ls-tree','-z','--name-only',candidate+':.github/workflows')
    .toString().split('\0').filter(Boolean);
  const pins={};
  for (const [key,file] of Object.entries(files)) {
    pins[key]=createHash('sha256').update(read('cat-file','blob',candidate+':'+file)).digest('hex');
  }
  return {candidate,workflows,pins};
}
function reviewedWorkflow(repo, candidate) {
  return repo.name==='sornar/pm-workspace' && repo.defaultBranch==='main' &&
    repo.mainProtected===true && repo.workflowId===387254580 &&
    repo.workflowPath==='.github/workflows/verify.yml' && repo.workflowState==='active' &&
    repo.candidate===candidate && Array.isArray(repo.workflows) && repo.workflows.length===2 &&
    repo.workflows.includes('package-preview.yml') && repo.workflows.includes('verify.yml') &&
    Object.entries(reviewedPins).every(([key,digest])=>repo.pins?.[key]===digest);
}

export function cacheReserve(receipts, largestNpmBytes, largestCodeqlBytes) {
  if (![receipts,largestNpmBytes,largestCodeqlBytes].every(x=>valid(x) && x>0)) return null;
  // One cold npm cache per Verify (including recovery), two CodeQL caches and 5% margin.
  const scaled=(receipts*largestNpmBytes + 2*largestCodeqlBytes)*105;
  return valid(scaled) ? Math.ceil(scaled/100) : null;
}

// Do not treat the number of status buckets as the number of running jobs.
export function activeRunCount(queue) {
  if (!Array.isArray(queue) || queue.length!==queueStates.length ||
      !queueStates.every(state=>queue.some(entry=>entry?.status===state && valid(entry.count)))) return null;
  const total=queue.reduce((sum,row)=>sum+row.count,0);
  return valid(total)?total:null;
}

export function forecast(s, now = Date.now()) {
  const reasons = [];
  const repoOnly=s.scope==='public-repository';
  const repo=s.repository ?? {};
  if (s.scope!==undefined && !repoOnly) reasons.push('RECHECK_SCOPE');
  const asOf = Date.parse(s.asOf), cycle = Date.parse(s.cycle), reset = Date.parse(s.reset);
  const hours = (reset-cycle)/3600000;
  const fresh=typeof s.asOf==='string' && asOf <= now && now-asOf <= 15*60000;
  const validCycle=asOf>=cycle && now<reset && hours>=28*24 && hours<=31*24;
  if (!fresh || ((!repoOnly || s.storageGBHours!==null) && !validCycle)) reasons.push('REFRESH_BILLING');
  const freePlan=s.plan==='Free' || (repoOnly && s.plan===null && repo.planCeiling==='Free');
  if (repoOnly) {
    if (repo.planCeiling!=='Free' || repo.additionalUSD!==0 || repo.mandatoryOnly!==true ||
        (s.freeBlockedOverage!==null && s.freeBlockedOverage!==true)) reasons.push('RECHECK_PLAN_AND_CAP');
  } else if (s.freeBlockedOverage !== true) reasons.push('RECHECK_PLAN_AND_CAP');
  const exact=sha(s.candidate) && s.candidate===s.expected;
  if (!exact) reasons.push('RECHECK_SHA');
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
    s.standardHosted===true && s.runner==='ubuntu-latest' && freePlan && s.actionsEnabled===true &&
    (!repoOnly || (exact && reviewedWorkflow(repo,s.candidate)));
  if (!eligible) reasons.push('RECHECK_PUBLIC_RUNNER');
  if (s.securityReviewed!==true || s.fairUseReviewed!==true) reasons.push('REVIEW_PUBLIC_SAFETY');
  // One deliberate submission. GitHub queues it if the owner has no available runners.
  const concurrent=repoOnly ? 1 : Math.min(2,remaining.length+extraVerify+extraPackages);
  if (!(repoOnly && s.freeSlots===null) && (!valid(s.freeSlots) || s.freeSlots<concurrent))
    reasons.push('REVIEW_CONCURRENCY');
  const minimum=jobsMin+reserve;
  // Conservative peak estimates for this repository. Keep accrued GB-hours separate.
  // Every Verify writes a receipt, including the reserved recovery run.
  const receipts = remaining.length + extraVerify + extraPackages + 1;
  const newBytes = slots * 24000000 + receipts * 1000000;
  const peak = valid(s.repoBytes) && valid(s.repoBytes+newBytes) ? s.repoBytes + newBytes : null;
  const peakWithShared=peak!==null && valid(s.sharedBytes) && valid(peak+s.sharedBytes) ? peak+s.sharedBytes : null;
  // Public repo planning never reports an unobserved account total as zero.
  const storagePeak=repoOnly && s.sharedBytes===null ? peak : peakWithShared;
  const checkHours=!repoOnly || s.storageGBHours!==null;
  if (storagePeak===null || storagePeak>500000000 ||
      (checkHours && (!Number.isFinite(s.storageGBHours) || s.storageGBHours<0 ||
        !(s.storageGBHours+storagePeak/1e9*Math.ceil((reset-now)/3600000) <= .5*hours))))
    reasons.push(repoOnly?'RECHECK_REPOSITORY_STORAGE':'RECHECK_SHARED_STORAGE');
  const cachePeak=valid(s.cacheBytes) && valid(s.cacheGrowthBytes) && valid(s.cacheBytes+s.cacheGrowthBytes)
    ? s.cacheBytes+s.cacheGrowthBytes : null;
  const minimumGrowth=repoOnly ? cacheReserve(receipts,repo.largestNpmBytes,repo.largestCodeqlBytes) : 0;
  // A payment-method restriction does not prove an account plan or configured limit.
  // In that case use only the included 10 GB, without assuming eviction or a paid buffer.
  const cacheLimit=!repoOnly || (repo.cacheLimitGB===null && repo.cacheAccess==='payment-method-required')
    ? 10 : repo.cacheAccess==='observed' ? repo.cacheLimitGB : null;
  if (cachePeak===null || !valid(cacheLimit) || cacheLimit<1 || cacheLimit>10 ||
      cachePeak>cacheLimit*1e9 || minimumGrowth===null || s.cacheGrowthBytes<minimumGrowth)
    reasons.push('RECHECK_CACHE');
  return {status:reasons.length?'RESOURCE_BLOCKED':'REVIEW_REQUIRED',reasons,
    remaining,jobsMin,reserve,minimum,concurrent,forecastComputeUSD:eligible?0:null,
    newBytes,peak,peakWithShared,cachePeak,dispatch:false};
}

export function forecastForCheckout(input, cwd=process.cwd(), now=Date.now()) {
  if (input.scope!=='public-repository') return forecast(input,now);
  // An operator snapshot alone cannot attest the Git objects used by the CLI.
  let source;
  try { source=inspectWorkflowSource(input.candidate,cwd); } catch { source=null; }
  if (!source || !reviewedWorkflow({...input.repository,...source},input.expected))
    return forecast({...input,repository:null},now);
  return forecast(input,now);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input=JSON.parse(readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
  const plan=forecastForCheckout(input);
  console.log(JSON.stringify(plan,null,2));
  if (plan.reasons.length) process.exitCode=2;
}
