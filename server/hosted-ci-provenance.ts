import {createHash} from 'node:crypto';
import {crc32,inflateRawSync} from 'node:zlib';
import type {ReleaseEvidenceRow} from '../src/domain/release-acceptance.ts';

export const HOSTED_CI_CHECKS=Object.freeze(['UNIT','KPI','LINT','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E']);
const WORKFLOW='.github/workflows/verify.yml',WRITER='scripts/write-ci-release-evidence.ts';
const API='https://api.github.com',MAX_BYTES=1024*1024;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const obj=(v:unknown,code:string)=>{if(!record(v))throw new Error(code);return v;};
const need=(condition:unknown,code:string)=>{if(!condition)throw new Error(code);};
const integer=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{40}$/i.test(v);
const same=(a:unknown,b:unknown)=>sha(a)&&sha(b)&&a.toLowerCase()===b.toLowerCase();
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
const repository=(v:unknown):v is string=>typeof v==='string'&&/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/i.test(v);
const keysOnly=(v:Record<string,unknown>,keys:readonly string[])=>Object.keys(v).every(key=>keys.includes(key));

export interface HostedCiPolicy {
 schema:'smartkpi.hosted-ci-policy.v1';repository:string;repositoryId:number;workflowId:number;
 workflowSha256:string;receiptWriterSha256:string;
}
export interface HostedCiLocator {runId:number;runAttempt:number;pullRequestNumber?:number;}
export interface GitHubReader {json(path:string):Promise<unknown>;archive(repository:string,id:number):Promise<Uint8Array>;}
export interface HostedCiResult {pass:boolean;reasons:string[];provenance?:Record<string,unknown>;}
const verified=new WeakMap<object,ReleaseEvidenceRow>();
/** Saved JSON cannot recreate this in-process capability. */
export function getHostedCiEvidence(result:unknown):ReleaseEvidenceRow|null {
 const row=record(result)?verified.get(result):undefined;return row?{...row}:null;
}
async function bounded(response:Response):Promise<Buffer>{
 need(!response.headers.has('content-length')||Number(response.headers.get('content-length'))<=MAX_BYTES,'GITHUB_BODY_TOO_LARGE');
 const chunks:Uint8Array[]=[];let size=0;
 if(response.body){
  const reader=response.body.getReader();
  try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;
   if(size>MAX_BYTES){await reader.cancel();throw new Error('GITHUB_BODY_TOO_LARGE');}chunks.push(part.value);
  }}finally{reader.releaseLock();}
 }
 return Buffer.concat(chunks);
}
/** Only GET to fixed api.github.com; credentials are never forwarded to artifact storage. */
export function createGitHubReader(token?:string,fetcher:typeof fetch=fetch):GitHubReader {
 const request=async(path:string)=>{
  need(path.startsWith('/repos/')&&!path.startsWith('//')&&!/[\r\n]/.test(path),'GITHUB_PATH_INVALID');
  const url=new URL(path,API);need(url.origin===API,'GITHUB_ORIGIN_INVALID');
  try{return await fetcher(url.href,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(15000),
   headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Cache-Control':'no-cache',
    ...(token?{Authorization:'Bearer '+token}:{})}});
  }catch{throw new Error('GITHUB_REQUEST_UNAVAILABLE');}
 };
 return {
  async json(path){
   const response=await request(path);need(response.status===200,'GITHUB_HTTP_'+response.status);
   const bytes=await bounded(response);
   try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as unknown;}
   catch{throw new Error('GITHUB_JSON_INVALID');}
  },
  async archive(repo,id){
   need(repository(repo)&&integer(id),'ARTIFACT_LOCATOR_INVALID');
   let response=await request('/repos/'+repo+'/actions/artifacts/'+id+'/zip');
   if(response.status===302){
    const location=response.headers.get('location');need(location,'ARTIFACT_REDIRECT_MISSING');
    let url:URL;try{url=new URL(location!);}catch{throw new Error('ARTIFACT_REDIRECT_INVALID');}
    need(url.protocol==='https:'&&!url.username&&!url.password&&(!url.port||url.port==='443')
     &&(url.hostname.endsWith('.blob.core.windows.net')||url.hostname.endsWith('.actions.githubusercontent.com')),'ARTIFACT_REDIRECT_UNTRUSTED');
    try{response=await fetcher(url.href,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(15000)});}
    catch{throw new Error('ARTIFACT_DOWNLOAD_UNAVAILABLE');}
   }
   need(response.status===200,'ARTIFACT_HTTP_'+response.status);return bounded(response);
  },
 };
}
/** One bounded JSON member; no filesystem extraction, ZIP64, encryption or extra entries. */
function receiptFromArchive(bytes:Uint8Array):unknown {
 const b=Buffer.from(bytes);need(b.length>=98&&b.length<=MAX_BYTES,'ARTIFACT_ZIP_INVALID');
 const end=b.length-22;
 need(b.readUInt32LE(end)===0x06054b50&&b.readUInt16LE(end+4)===0&&b.readUInt16LE(end+6)===0
  &&b.readUInt16LE(end+8)===1&&b.readUInt16LE(end+10)===1&&b.readUInt16LE(end+20)===0,'ARTIFACT_ZIP_LAYOUT_INVALID');
 const central=b.readUInt32LE(end+16),centralSize=b.readUInt32LE(end+12);
 need(central+centralSize===end&&central+46<=end&&b.readUInt32LE(central)===0x02014b50,'ARTIFACT_ZIP_DIRECTORY_INVALID');
 const flags=b.readUInt16LE(central+8),method=b.readUInt16LE(central+10),crc=b.readUInt32LE(central+16),
  compressed=b.readUInt32LE(central+20),size=b.readUInt32LE(central+24),nameLength=b.readUInt16LE(central+28),
  extraLength=b.readUInt16LE(central+30),commentLength=b.readUInt16LE(central+32);
 need((flags&~0x808)===0&&[0,8].includes(method)&&size<=256*1024&&compressed<=MAX_BYTES
  &&b.readUInt16LE(central+34)===0&&b.readUInt32LE(central+42)===0
  &&central+46+nameLength+extraLength+commentLength===end,'ARTIFACT_ZIP_MEMBER_INVALID');
 const name=b.subarray(central+46,central+46+nameLength);
 need(name.toString('utf8')==='release-evidence.ci.json','ARTIFACT_MEMBER_NOT_ALLOWED');
 need(b.readUInt32LE(0)===0x04034b50&&b.readUInt16LE(6)===flags&&b.readUInt16LE(8)===method,'ARTIFACT_ZIP_LOCAL_INVALID');
 const localName=b.readUInt16LE(26),localExtra=b.readUInt16LE(28),start=30+localName+localExtra,finish=start+compressed;
 need(localName===nameLength&&b.subarray(30,30+localName).equals(name)&&finish<=central,'ARTIFACT_ZIP_LOCAL_NAME_INVALID');
 if(flags&8){
  let descriptor=finish;if(b.readUInt32LE(descriptor)===0x08074b50)descriptor+=4;
  need(descriptor+12===central&&b.readUInt32LE(descriptor)===crc&&b.readUInt32LE(descriptor+4)===compressed
   &&b.readUInt32LE(descriptor+8)===size,'ARTIFACT_ZIP_DESCRIPTOR_INVALID');
 }else need(finish===central&&b.readUInt32LE(14)===crc&&b.readUInt32LE(18)===compressed&&b.readUInt32LE(22)===size,'ARTIFACT_ZIP_SIZE_INVALID');
 const payload=method===0?b.subarray(start,finish):inflateRawSync(b.subarray(start,finish),{maxOutputLength:256*1024});
 need(payload.length===size&&crc32(payload)===crc,'ARTIFACT_ZIP_CRC_INVALID');
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload)) as unknown;
}
async function pages(reader:GitHubReader,path:string,field:'jobs'|'artifacts'){
 const all:Record<string,unknown>[]=[],seen=new Set<number>();let total:number|undefined;
 for(let page=1;page<=10;page++){
  const body=obj(await reader.json(path+'?per_page=100&page='+page),'GITHUB_PAGE_INVALID');
  need(typeof body.total_count==='number'&&Number.isSafeInteger(body.total_count)&&body.total_count>=0
   &&body.total_count<=1000&&(total===undefined||total===body.total_count)&&Array.isArray(body[field]),'GITHUB_PAGE_COUNT_INVALID');
  total=body.total_count as number;const rows=body[field] as unknown[];
  need(rows.length<=100&&all.length+rows.length<=total,'GITHUB_PAGE_OVERFLOW');
  for(const value of rows){const row=obj(value,'GITHUB_PAGE_ROW_INVALID');need(integer(row.id)&&!seen.has(row.id),'GITHUB_PAGE_DUPLICATE_ID');seen.add(row.id as number);all.push(row);}
  if(all.length===total)return all;
  need(rows.length===100,'GITHUB_PAGINATION_INCOMPLETE');
 }
 throw new Error('GITHUB_PAGINATION_LIMIT');
}
async function sourceDigest(reader:GitHubReader,prefix:string,path:string,candidate:string){
 const body=obj(await reader.json(prefix+'/contents/'+path+'?ref='+candidate),'GITHUB_SOURCE_INVALID');
 need(body.type==='file'&&body.path===path&&body.encoding==='base64'&&typeof body.content==='string','GITHUB_SOURCE_INVALID');
 const encoded=(body.content as string).replace(/\n/g,''),bytes=Buffer.from(encoded,'base64');
 need(bytes.toString('base64')===encoded,'GITHUB_SOURCE_ENCODING_INVALID');return hash(bytes);
}
function runIdentity(value:unknown,policy:HostedCiPolicy,locator:HostedCiLocator){
 const run=obj(value,'GITHUB_RUN_INVALID'),repo=obj(run.repository,'GITHUB_RUN_REPOSITORY_INVALID');
 need(run.id===locator.runId&&run.run_attempt===locator.runAttempt,'GITHUB_RUN_ATTEMPT_MISMATCH');
 need(repo.id===policy.repositoryId&&typeof repo.full_name==='string'&&repo.full_name.toLowerCase()===policy.repository.toLowerCase(),'GITHUB_RUN_REPOSITORY_MISMATCH');
 need(run.workflow_id===policy.workflowId&&typeof run.path==='string'&&run.path.split('@')[0]===WORKFLOW,'GITHUB_WORKFLOW_MISMATCH');
 need(run.event==='push'||run.event==='pull_request','GITHUB_EVENT_UNSUPPORTED');
 need(run.status==='completed'&&run.conclusion==='success'&&sha(run.head_sha),'GITHUB_RUN_NOT_SUCCESSFUL');
 const headRepo=obj(run.head_repository,'GITHUB_HEAD_REPOSITORY_INVALID');need(integer(headRepo.id),'GITHUB_HEAD_REPOSITORY_INVALID');
 return run;
}
/** The injected reader is a trusted-code test seam, never an input-file/CLI transport override. */
export async function collectHostedCi(
 candidateSha:string,policyInput:unknown,locatorInput:unknown,reader:GitHubReader=createGitHubReader(process.env.GITHUB_TOKEN),
):Promise<HostedCiResult>{
 try{
  need(sha(candidateSha),'HOSTED_CANDIDATE_INVALID');
  const p=obj(policyInput,'HOSTED_POLICY_MISSING'),l=obj(locatorInput,'HOSTED_RUN_LOCATOR_MISSING');
  need(p.schema==='smartkpi.hosted-ci-policy.v1'&&repository(p.repository)&&integer(p.repositoryId)&&integer(p.workflowId)
   &&typeof p.workflowSha256==='string'&&/^[a-f0-9]{64}$/.test(p.workflowSha256)
   &&typeof p.receiptWriterSha256==='string'&&/^[a-f0-9]{64}$/.test(p.receiptWriterSha256),'HOSTED_POLICY_INVALID');
  need(integer(l.runId)&&integer(l.runAttempt)&&(l.pullRequestNumber===undefined||integer(l.pullRequestNumber)),'HOSTED_RUN_LOCATOR_INVALID');
  const policy=p as unknown as HostedCiPolicy,locator=l as unknown as HostedCiLocator,prefix='/repos/'+policy.repository;
  const repo=obj(await reader.json(prefix),'GITHUB_REPOSITORY_INVALID');
  need(repo.id===policy.repositoryId&&typeof repo.full_name==='string'&&repo.full_name.toLowerCase()===policy.repository.toLowerCase(),'GITHUB_REPOSITORY_MISMATCH');
  const commit=obj(await reader.json(prefix+'/commits/'+candidateSha),'GITHUB_COMMIT_INVALID');need(same(commit.sha,candidateSha),'GITHUB_CANDIDATE_MISMATCH');
  const latest=runIdentity(await reader.json(prefix+'/actions/runs/'+locator.runId),policy,locator);
  const attempt=runIdentity(await reader.json(prefix+'/actions/runs/'+locator.runId+'/attempts/'+locator.runAttempt),policy,locator);
  need(same(latest.head_sha,attempt.head_sha)&&latest.event===attempt.event,'GITHUB_ATTEMPT_IDENTITY_MISMATCH');
  const headRepo=obj(latest.head_repository,'GITHUB_HEAD_REPOSITORY_INVALID');
  need(headRepo.id===obj(attempt.head_repository,'GITHUB_HEAD_REPOSITORY_INVALID').id,'GITHUB_ATTEMPT_REPOSITORY_MISMATCH');
  let pull:Record<string,unknown>|null=null,prHead:Record<string,unknown>|null=null,prBase:Record<string,unknown>|null=null;
  if(latest.event==='push'){
   need(l.pullRequestNumber===undefined&&same(latest.head_sha,candidateSha)&&headRepo.id===policy.repositoryId,'GITHUB_PUSH_CANDIDATE_MISMATCH');
  }else{
   need(integer(locator.pullRequestNumber),'GITHUB_PR_LOCATOR_REQUIRED');
   pull=obj(await reader.json(prefix+'/pulls/'+locator.pullRequestNumber),'GITHUB_PR_INVALID');
   prHead=obj(pull.head,'GITHUB_PR_HEAD_INVALID');prBase=obj(pull.base,'GITHUB_PR_BASE_INVALID');
   need(pull.number===locator.pullRequestNumber&&sha(prHead.sha)&&sha(prBase.sha)&&same(pull.merge_commit_sha,candidateSha)
    &&obj(prBase.repo,'GITHUB_PR_REPOSITORY_INVALID').id===policy.repositoryId
    &&obj(prHead.repo,'GITHUB_PR_REPOSITORY_INVALID').id===headRepo.id,'GITHUB_PR_CANDIDATE_MISMATCH');
   const associations=Array.isArray(latest.pull_requests)?latest.pull_requests.filter(value=>record(value)&&value.number===locator.pullRequestNumber):[];
   need(associations.length===1,'GITHUB_PR_ASSOCIATION_MISSING');
   const association=obj(associations[0],'GITHUB_PR_ASSOCIATION_INVALID');
   need(same(obj(association.head,'GITHUB_PR_ASSOCIATION_INVALID').sha,prHead.sha)
    &&same(obj(association.base,'GITHUB_PR_ASSOCIATION_INVALID').sha,prBase.sha)
    &&(same(latest.head_sha,prHead.sha)||same(latest.head_sha,candidateSha)),'GITHUB_PR_SNAPSHOT_MISMATCH');
   need(Array.isArray(commit.parents)&&commit.parents.length===2&&same(obj(commit.parents[0],'GITHUB_MERGE_PARENT_INVALID').sha,prBase.sha)
    &&same(obj(commit.parents[1],'GITHUB_MERGE_PARENT_INVALID').sha,prHead.sha),'GITHUB_MERGE_PARENTS_MISMATCH');
  }
  need(await sourceDigest(reader,prefix,WORKFLOW,candidateSha)===policy.workflowSha256,'GITHUB_WORKFLOW_CONTENT_MISMATCH');
  need(await sourceDigest(reader,prefix,WRITER,candidateSha)===policy.receiptWriterSha256,'GITHUB_RECEIPT_WRITER_MISMATCH');
  const jobs=await pages(reader,prefix+'/actions/runs/'+locator.runId+'/attempts/'+locator.runAttempt+'/jobs','jobs');
  need(jobs.every(job=>job.run_id===locator.runId&&same(job.head_sha,latest.head_sha)),'GITHUB_JOB_IDENTITY_MISMATCH');
  const matches=jobs.filter(job=>job.name==='verify');need(matches.length===1,'GITHUB_REQUIRED_JOB_NOT_UNIQUE');
  const job=matches[0];need(job.status==='completed'&&job.conclusion==='success'&&Array.isArray(job.steps),'GITHUB_REQUIRED_JOB_NOT_SUCCESSFUL');
  for(const check of HOSTED_CI_CHECKS){
   const steps=(job.steps as unknown[]).filter(value=>record(value)&&value.name==='Verify '+check);
   need(steps.length===1&&obj(steps[0],'GITHUB_STEP_INVALID').status==='completed'
    &&obj(steps[0],'GITHUB_STEP_INVALID').conclusion==='success','GITHUB_REQUIRED_STEP_NOT_SUCCESSFUL_'+check);
  }
  const artifacts=await pages(reader,prefix+'/actions/runs/'+locator.runId+'/artifacts','artifacts');
  const selected=artifacts.filter(a=>a.name==='ci-release-evidence-attempt-'+locator.runAttempt);
  need(selected.length===1,'GITHUB_ARTIFACT_NOT_UNIQUE');const artifact=selected[0];
  const artifactRun=obj(artifact.workflow_run,'GITHUB_ARTIFACT_RUN_INVALID');
  need(artifact.expired===false&&integer(artifact.size_in_bytes)&&artifact.size_in_bytes<=MAX_BYTES
   &&typeof artifact.digest==='string'&&/^sha256:[a-f0-9]{64}$/.test(artifact.digest)
   &&artifactRun.id===locator.runId&&artifactRun.repository_id===policy.repositoryId
   &&artifactRun.head_repository_id===headRepo.id&&same(artifactRun.head_sha,latest.head_sha),'GITHUB_ARTIFACT_PROVENANCE_INVALID');
  const archive=await reader.archive(policy.repository,artifact.id as number);
  need('sha256:'+hash(archive)===artifact.digest,'GITHUB_ARTIFACT_DIGEST_MISMATCH');
  const receipt=obj(receiptFromArchive(archive),'GITHUB_RECEIPT_INVALID');
  need(keysOnly(receipt,['schema','repository','repositoryId','gitCommitSha','githubRunId','runAttempt','event','pullRequest',
   'hostVerification','steps','ciPassed','pmUatVerified','productionApproved'])
   &&receipt.schema==='smartkpi.ci-release-evidence.v2'&&receipt.repository===policy.repository&&receipt.repositoryId===policy.repositoryId
   &&same(receipt.gitCommitSha,candidateSha)&&receipt.githubRunId===String(locator.runId)&&receipt.runAttempt===locator.runAttempt
   &&receipt.event===latest.event&&receipt.hostVerification==='REQUIRES_GITHUB_RUN'
   &&receipt.ciPassed===true&&receipt.pmUatVerified===false&&receipt.productionApproved===false,'GITHUB_RECEIPT_IDENTITY_MISMATCH');
  if(pull){
   const pr=obj(receipt.pullRequest,'GITHUB_RECEIPT_PR_INVALID');
   need(keysOnly(pr,['number','headSha','baseSha','mergeSha'])&&pr.number===locator.pullRequestNumber&&same(pr.headSha,prHead!.sha)
    &&same(pr.baseSha,prBase!.sha)&&same(pr.mergeSha,candidateSha),'GITHUB_RECEIPT_PR_MISMATCH');
   const after=obj(await reader.json(prefix+'/pulls/'+locator.pullRequestNumber),'GITHUB_PR_CHANGED');
   need(same(obj(after.head,'GITHUB_PR_CHANGED').sha,prHead!.sha)&&same(obj(after.base,'GITHUB_PR_CHANGED').sha,prBase!.sha)
    &&same(after.merge_commit_sha,candidateSha),'GITHUB_PR_CHANGED');
  }else need(receipt.pullRequest===null,'GITHUB_RECEIPT_PR_UNEXPECTED');
  need(Array.isArray(receipt.steps)&&receipt.steps.length===HOSTED_CI_CHECKS.length,'GITHUB_RECEIPT_STEPS_INVALID');
  for(const check of HOSTED_CI_CHECKS){
   const steps=(receipt.steps as unknown[]).filter(value=>record(value)&&value.check===check);
   need(steps.length===1&&keysOnly(obj(steps[0],'GITHUB_RECEIPT_STEP_INVALID'),['check','status'])
    &&obj(steps[0],'GITHUB_RECEIPT_STEP_INVALID').status==='PASS','GITHUB_RECEIPT_CHECK_NOT_PASS_'+check);
  }
  const after=runIdentity(await reader.json(prefix+'/actions/runs/'+locator.runId),policy,locator);
  need(same(after.head_sha,latest.head_sha)&&after.event===latest.event&&obj(after.head_repository,'GITHUB_RUN_CHANGED').id===headRepo.id,'GITHUB_RUN_CHANGED');
  const result:HostedCiResult={pass:true,reasons:[],provenance:{observedAt:new Date().toISOString(),
   repository:policy.repository,repositoryId:policy.repositoryId,candidateSha,runId:locator.runId,runAttempt:locator.runAttempt,event:latest.event,
   runHeadSha:latest.head_sha,prHeadSha:prHead?.sha??null,prBaseSha:prBase?.sha??null,prMergeSha:pull?.merge_commit_sha??null,
   workflowId:policy.workflowId,workflowSha256:policy.workflowSha256,receiptWriterSha256:policy.receiptWriterSha256,
   artifactId:artifact.id,artifactDigest:artifact.digest,requiredChecks:[...HOSTED_CI_CHECKS],
  }};
  verified.set(result,{stage:'HOSTED_CI',check:'VERIFY',candidateSha,status:'PASS',verified:true,
   evidenceReference:'github-actions:'+policy.repository+'/'+locator.runId+'/attempts/'+locator.runAttempt+'/artifact/'+artifact.id+'@'+artifact.digest});
  return result;
 }catch(error){
  const message=error instanceof Error?error.message:'';
  return {pass:false,reasons:[/^[A-Z][A-Z0-9_]+$/.test(message)?message:'HOSTED_CI_UNVERIFIED']};
 }
}
