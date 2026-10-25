import {readFileSync,statSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

/** Untrusted until CD-03 independently binds this artifact to its GitHub run/attempt and reviewed writer. */
const checks=[
 ['UNIT','UNIT_OUTCOME'],['KPI','KPI_OUTCOME'],['LINT','LINT_OUTCOME'],
 ['TYPECHECK','TYPECHECK_OUTCOME'],['BUILD','BUILD_OUTCOME'],
 ['POSTGRES','POSTGRES_OUTCOME'],['CSV_REPEAT','CSV_OUTCOME'],['E2E','E2E_OUTCOME'],
] as const;
const status=(value:string|undefined)=>value==='success'?'PASS':value==='failure'?'FAIL':value==='skipped'?'SKIPPED':'NOT_RUN';
const positive=(value:string|undefined)=>{
 if(!value||! /^[1-9]\d*$/.test(value)||!Number.isSafeInteger(Number(value)))return null;return Number(value);
};
const gitSha=process.env.GITHUB_SHA??'',runId=process.env.GITHUB_RUN_ID??'',repo=process.env.GITHUB_REPOSITORY??'';
const repositoryId=positive(process.env.GITHUB_REPOSITORY_ID),runAttempt=positive(process.env.GITHUB_RUN_ATTEMPT);
const shaValid=/^[a-f0-9]{40}$/i.test(gitSha),runValid=positive(runId)!==null;
const checkout=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8',maxBuffer:1024*1024});
const tracked=spawnSync('git',['diff','--quiet','HEAD','--'],{encoding:'utf8',maxBuffer:1024*1024});
const checkoutVerified=checkout.status===0&&shaValid&&checkout.stdout.trim().toLowerCase()===gitSha.toLowerCase()&&tracked.status===0;
const repoValid=/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/i.test(repo);
const event=['push','pull_request'].includes(process.env.GITHUB_EVENT_NAME??'')?process.env.GITHUB_EVENT_NAME:null;
let pullRequest:{number:number;headSha:string;baseSha:string;mergeSha:string}|null=null;
if(event==='pull_request'){
 try{
  const path=process.env.GITHUB_EVENT_PATH;if(!path||statSync(path).size>1024*1024)throw new Error('EVENT_INVALID');
  const payload=JSON.parse(readFileSync(path,'utf8')) as {number?:number;pull_request?:{head?:{sha?:string};base?:{sha?:string}}};
  const head=payload.pull_request?.head?.sha,base=payload.pull_request?.base?.sha;
  if(!Number.isSafeInteger(payload.number)||!payload.number||payload.number<=0||typeof head!=='string'||typeof base!=='string'
   ||! /^[a-f0-9]{40}$/i.test(head)||! /^[a-f0-9]{40}$/i.test(base)||!shaValid)throw new Error('PR_INVALID');
  pullRequest={number:payload.number,headSha:head,baseSha:base,mergeSha:gitSha};
 }catch{/* Invalid metadata produces a failed, sanitized receipt below. */}
}
const metadataValid=checkoutVerified&&shaValid&&runValid&&repoValid&&repositoryId!==null&&runAttempt!==null&&event!==null
 &&(event!=='pull_request'||pullRequest!==null);
const steps=checks.map(([check,key])=>({check,status:status(process.env[key])}));
const receipt={
 schema:'smartkpi.ci-release-evidence.v2',repository:repoValid?repo:null,repositoryId,
 gitCommitSha:checkoutVerified?gitSha:null,githubRunId:runValid?runId:null,runAttempt,event,pullRequest,
 hostVerification:'REQUIRES_GITHUB_RUN',steps,ciPassed:metadataValid&&steps.every(step=>step.status==='PASS'),
 pmUatVerified:false,productionApproved:false,
};
writeFileSync('release-evidence.ci.json',JSON.stringify(receipt,null,2)+'\n',{encoding:'utf8',mode:0o600});
if(!metadataValid)process.exitCode=1;
