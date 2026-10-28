import {closeSync,fstatSync,lstatSync,openSync,readFileSync,readSync,realpathSync,statSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {isAbsolute,relative,resolve,sep} from 'node:path';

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
// H is a normal tracked index entry. Lowercase tags include assume-unchanged;
// S/s identify skip-worktree. Do not let either suppress the tracked diff.
const readIndexFlags=()=>spawnSync('git',['ls-files','-v','-z'],{timeout:15000,maxBuffer:8*1024*1024});
const safeIndexFlags=(value:Buffer|null):boolean=>{
 if(!Buffer.isBuffer(value)||value.length===0||value[value.length-1]!==0)return false;
 let start=0;
 for(let i=0;i<value.length;i++)if(value[i]===0){
  if(i<=start+2||value[start]!==0x48||value[start+1]!==0x20)return false;
  start=i+1;
 }
 return start===value.length;
};
/** Compare actual tracked bytes; Git's stat cache is not content evidence. */
const trackedBytesMatch=(candidate:string):boolean=>{
 try{
  const root=spawnSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:15000,maxBuffer:1024*1024});
  if(root.status!==0)return false;
  const worktree=realpathSync(root.stdout.trim());
  const tree=spawnSync('git',['--no-replace-objects','ls-tree','--full-tree','-r','-z',candidate],{timeout:15000,maxBuffer:8*1024*1024});
  if(tree.status!==0)return false;
  const listing=new TextDecoder('utf-8',{fatal:true}).decode(tree.stdout);
  if(!listing||!listing.endsWith('\0'))return false;
  const paths=new Set<string>(),entries:Array<{path:string;oid:string}>=[];
  for(const item of listing.slice(0,-1).split('\0')){
   const match=/^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/s.exec(item);
   if(!match)return false;
   const path=match[3];
   if(isAbsolute(path)||path.includes('\\')||path.includes(':')||paths.has(path)
    ||path.split('/').some(part=>!part||part==='.'||part==='..'||part.toLowerCase()==='.git'))return false;
   paths.add(path);entries.push({path,oid:match[2]});
  }
  const batch=spawnSync('git',['--no-replace-objects','cat-file','--batch'],{
   input:entries.map(entry=>entry.oid).join('\n')+'\n',timeout:30000,maxBuffer:32*1024*1024,
  });
  if(batch.status!==0)return false;
  let offset=0;
  for(const entry of entries){
   const end=batch.stdout.indexOf(10,offset);if(end<0)return false;
   const header=/^([a-f0-9]{40}) blob (\d+)$/.exec(batch.stdout.subarray(offset,end).toString('utf8'));
   if(!header||header[1]!==entry.oid)return false;
   const size=Number(header[2]),start=end+1,next=start+size;
   if(!Number.isSafeInteger(size)||size<0||size>32*1024*1024||next>=batch.stdout.length||batch.stdout[next]!==10)return false;
   const file=resolve(worktree,entry.path),stat=lstatSync(file),inside=relative(worktree,realpathSync(file));
   if(!stat.isFile()||stat.size!==size||!inside||inside==='..'||inside.startsWith('..'+sep)||isAbsolute(inside))return false;
   const fd=openSync(file,'r');
   try{
    const opened=fstatSync(fd);if(!opened.isFile()||opened.size!==size)return false;
    const actual=Buffer.allocUnsafe(size);let read=0;
    while(read<size){const count=readSync(fd,actual,read,size-read,read);if(count<=0)return false;read+=count;}
    if(readSync(fd,Buffer.allocUnsafe(1),0,1,size)!==0||!actual.equals(batch.stdout.subarray(start,next)))return false;
   }finally{closeSync(fd);}
   offset=next+1;
  }
  return offset===batch.stdout.length;
 }catch{return false;}
};
const flagsBefore=readIndexFlags();
const checkout=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8',maxBuffer:1024*1024});
const tracked=spawnSync('git',['diff','--quiet','HEAD','--'],{encoding:'utf8',maxBuffer:1024*1024});
const bytesVerified=shaValid&&tracked.status===0&&flagsBefore.status===0&&safeIndexFlags(flagsBefore.stdout)&&trackedBytesMatch(gitSha);
const flagsAfter=readIndexFlags();
const checkoutAfter=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8',maxBuffer:1024*1024});
const checkoutVerified=checkout.status===0&&checkoutAfter.status===0&&shaValid
 &&checkout.stdout.trim().toLowerCase()===gitSha.toLowerCase()&&checkoutAfter.stdout.trim().toLowerCase()===gitSha.toLowerCase()
 &&tracked.status===0&&bytesVerified&&flagsBefore.status===0&&flagsAfter.status===0
 &&safeIndexFlags(flagsBefore.stdout)&&safeIndexFlags(flagsAfter.stdout)&&flagsBefore.stdout.equals(flagsAfter.stdout);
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
