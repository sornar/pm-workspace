import {writeFileSync} from 'node:fs';

/** Minimal CI-generated receipt. It is not PM UAT or GitHub-host attestation. */
const checks=[
 ['UNIT','UNIT_OUTCOME'],['KPI','KPI_OUTCOME'],['LINT','LINT_OUTCOME'],
 ['TYPECHECK','TYPECHECK_OUTCOME'],['BUILD','BUILD_OUTCOME'],
 ['POSTGRES','POSTGRES_OUTCOME'],['CSV_REPEAT','CSV_OUTCOME'],['E2E','E2E_OUTCOME'],
] as const;
const status=(value:string|undefined)=>{
 if(value==='success')return 'PASS';
 if(value==='failure')return 'FAIL';
 if(value==='skipped')return 'SKIPPED';
 return 'NOT_RUN';
};
const gitSha=process.env.GITHUB_SHA??'',runId=process.env.GITHUB_RUN_ID??'';
const shaValid=/^[a-f0-9]{40}$/i.test(gitSha),runValid=/^\d+$/.test(runId);
const steps=checks.map(([check,key])=>({check,status:status(process.env[key])}));
const receipt={
 schema:'smartkpi.ci-release-evidence.v1',
 gitCommitSha:shaValid?gitSha:null,
 githubRunId:runValid?runId:null,
 event:['push','pull_request'].includes(process.env.GITHUB_EVENT_NAME??'')?process.env.GITHUB_EVENT_NAME:null,
 hostVerification:'REQUIRES_GITHUB_RUN',
 steps,
 ciPassed:shaValid&&runValid&&steps.every(step=>step.status==='PASS'),
 pmUatVerified:false,
 productionApproved:false,
};
writeFileSync('release-evidence.ci.json',JSON.stringify(receipt,null,2)+'\n',{encoding:'utf8',mode:0o600});
if(!shaValid||!runValid)process.exitCode=1;
