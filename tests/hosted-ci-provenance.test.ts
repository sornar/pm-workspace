import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {crc32,deflateRawSync} from 'node:zlib';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {assembleTrustedReleaseEvidence} from '../server/release-evidence.ts';

const moduleUrl=new URL('../server/hosted-ci-provenance.ts',import.meta.url).href;
const SHA='a'.repeat(40),HEAD='b'.repeat(40),BASE='c'.repeat(40);
const CHECKS=['UNIT','KPI','LINT','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E'];
const localChecks=['G1_SCOPE','G2_MANUAL_PREVIEW_CONFIRM','G3_UTF8_CSV','UNIT','KPI','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E','DEPENDENCIES'];
const g5Checks=['ALIAS','LIVE_SOURCE','BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE'];
const freshness=()=>({schema:'smartkpi.release-freshness-policy.v1',clockSkewSeconds:30,uatMaxAgeSeconds:3600,approvalMaxAgeSeconds:900,lintMaxAgeSeconds:3600,uatEnvironment:'demo-fixture',
 localCheckMaxAgeSeconds:Object.fromEntries(localChecks.map(name=>[name,3600])),g5CheckMaxAgeSeconds:Object.fromEntries(g5Checks.map(name=>[name,300])),
 target:{environment:'production',projectId:'project-fixture',alias:'fixture.invalid',buildRoot:'.',action:'promote'},rollbackMethod:'fixture-rehearsal'});
const hash=(data:Uint8Array|string)=>createHash('sha256').update(data).digest('hex');
const zip=(data:Buffer,name='release-evidence.ci.json')=>{
 const filename=Buffer.from(name),compressed=deflateRawSync(data),crc=crc32(data);
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);
 local.writeUInt32LE(crc,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(filename.length,26);
 const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(8,10);
 central.writeUInt32LE(crc,16);central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(filename.length,28);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
 end.writeUInt32LE(central.length+filename.length,12);end.writeUInt32LE(local.length+filename.length+compressed.length,16);
 return Buffer.concat([local,filename,compressed,central,filename,end]);
};
function fixture(pr=false){
 const repository={id:7,full_name:'fixture/repo'};
 const workflow=Buffer.from('reviewed workflow fixture'),writer=Buffer.from('reviewed receipt writer fixture');
 const policy={schema:'smartkpi.hosted-ci-policy.v1',repository:'fixture/repo',repositoryId:7,workflowId:9,
  workflowSha256:hash(workflow),receiptWriterSha256:hash(writer)};
 const locator={runId:11,runAttempt:2,...(pr?{pullRequestNumber:13}:{})};
 const run={id:11,run_attempt:2,status:'completed',conclusion:'success',event:pr?'pull_request':'push',
  workflow_id:9,path:'.github/workflows/verify.yml',head_sha:pr?HEAD:SHA,repository,
  head_repository:repository,pull_requests:pr?[{number:13,head:{sha:HEAD},base:{sha:BASE}}]:[]};
 const job={id:17,run_id:11,head_sha:run.head_sha,name:'verify',status:'completed',conclusion:'success',
  steps:CHECKS.map((check,i)=>({name:'Verify '+check,number:i+1,status:'completed',conclusion:'success'}))};
 const receipt={schema:'smartkpi.ci-release-evidence.v2',repository:'fixture/repo',repositoryId:7,gitCommitSha:SHA,
  githubRunId:'11',runAttempt:2,event:run.event,pullRequest:pr?{number:13,headSha:HEAD,baseSha:BASE,mergeSha:SHA}:null,
  hostVerification:'REQUIRES_GITHUB_RUN',steps:CHECKS.map(check=>({check,status:'PASS'})),ciPassed:true,pmUatVerified:false,productionApproved:false};
 const archive=zip(Buffer.from(JSON.stringify(receipt)));
 const artifact={id:19,name:'ci-release-evidence-attempt-2',expired:false,size_in_bytes:archive.length,digest:'sha256:'+hash(archive),
  workflow_run:{id:11,repository_id:7,head_repository_id:7,head_sha:run.head_sha}};
 const pull={number:13,head:{sha:HEAD,repo:repository},base:{sha:BASE,repo:repository},merge_commit_sha:SHA};
 const state={policy,locator,run,attempt:structuredClone(run),after:structuredClone(run),job,receipt,archive,artifact,pull,
  afterPull:structuredClone(pull),commit:{sha:SHA,parents:pr?[{sha:BASE},{sha:HEAD}]:[{sha:BASE}]},
  jobs:[job],artifacts:[artifact],calls:[] as string[],mutatePages:false};
 let runs=0,prs=0;
 const reader={
  async json(path:string):Promise<unknown>{
   state.calls.push(path);
   if(path==='/repos/fixture/repo')return structuredClone(repository);
   if(path==='/repos/fixture/repo/commits/'+SHA)return structuredClone(state.commit);
   if(path==='/repos/fixture/repo/actions/runs/11')return structuredClone(++runs===1?state.run:state.after);
   if(path==='/repos/fixture/repo/actions/runs/11/attempts/2')return structuredClone(state.attempt);
   if(path.startsWith('/repos/fixture/repo/actions/runs/11/attempts/2/jobs?')){
    const page=Number(new URL('https://api.github.com'+path).searchParams.get('page'));
    return {total_count:state.jobs.length,jobs:structuredClone(state.jobs.slice((page-1)*100,page*100))};
   }
   if(path.startsWith('/repos/fixture/repo/actions/runs/11/artifacts?')){
    const page=Number(new URL('https://api.github.com'+path).searchParams.get('page'));
    return {total_count:state.artifacts.length,artifacts:structuredClone(state.artifacts.slice((page-1)*100,page*100))};
   }
   if(path.startsWith('/repos/fixture/repo/contents/')){
    const isWriter=path.includes('write-ci-release-evidence.ts');
    return {type:'file',path:isWriter?'scripts/write-ci-release-evidence.ts':'.github/workflows/verify.yml',
     encoding:'base64',content:(isWriter?writer:workflow).toString('base64')};
   }
   if(path==='/repos/fixture/repo/pulls/13')return structuredClone(++prs===1?state.pull:state.afterPull);
   throw new Error('UNEXPECTED_FIXTURE_REQUEST');
  },
  async archive(repo:string,id:number){assert.equal(repo,'fixture/repo');assert.equal(id,19);return state.archive;},
 };
 return {state,reader};
}
const refresh=(f:ReturnType<typeof fixture>)=>{
 f.state.archive=zip(Buffer.from(JSON.stringify(f.state.receipt)));
 f.state.artifact.digest='sha256:'+hash(f.state.archive);f.state.artifact.size_in_bytes=f.state.archive.length;
};
test('CD-03 fixes explicit hosted check labels and attempt-specific artifact identity',()=>{
 const source=readFileSync('.github/workflows/verify.yml','utf8');
 for(const check of CHECKS)assert.match(source,new RegExp('name: Verify '+check+'(?:\\r?\\n)'));
 assert.match(source,/name: ci-release-evidence-attempt-\$\{\{ github\.run_attempt \}\}/);
});
test('CD-03 signed generic HOSTED_CI claims cannot replace a fresh host observation',()=>{
 const keys=generateKeyPairSync('ed25519'),now=new Date().toISOString();
 const payload=JSON.stringify({schema:'smartkpi.release-receipt.v2',candidateSha:SHA,issuedAt:now,
  evidenceReference:'fixture:claim',kind:'checks',checks:[{stage:'HOSTED_CI',check:'VERIFY',status:'PASS',observedAt:now,evidenceReference:'fixture:fake'}]});
 const result=assembleTrustedReleaseEvidence(SHA,{schema:'smartkpi.release-bundle.v1',receipts:[
  {keyId:'fixture',payload,signature:sign(null,Buffer.from(payload),keys.privateKey).toString('base64')}]},{
  schema:'smartkpi.release-trust.v1',candidateSha:SHA,accountablePmMemberId:'fixture-pm',freshness:freshness(),authorities:[
   {keyId:'fixture',memberId:'fixture-reporter',publicKeyPem:keys.publicKey.export({format:'pem',type:'spki'}).toString(),checks:['HOSTED_CI/VERIFY']}]});
 assert.equal(result.pass,false);assert.equal(result.rows.length,0);assert.ok(result.reasons.includes('SPECIAL_GATE_BYPASS_REJECTED'));
});
test('CD-03 accepts exact push provenance and gives a non-serializable verified capability',async()=>{
 const {collectHostedCi,getHostedCiEvidence}=await import(moduleUrl);
 const f=fixture();const result=await collectHostedCi(SHA,f.state.policy,f.state.locator,f.reader);
 assert.equal(result.pass,true,JSON.stringify(result));
 const row=getHostedCiEvidence(result);assert.equal(row.stage,'HOSTED_CI');assert.equal(row.candidateSha,SHA);assert.equal(row.verified,true);
 assert.equal(getHostedCiEvidence(JSON.parse(JSON.stringify(result))),null);
 assert.ok(f.state.calls.includes('/repos/fixture/repo/actions/runs/11/attempts/2'));
 assert.ok(f.state.calls.some(path=>path.includes('/attempts/2/jobs?')));
 assert.equal(f.state.calls.filter(path=>path==='/repos/fixture/repo/actions/runs/11').length,2);
});
test('CD-03 rejects repo/SHA/run/attempt/workflow mismatches and unsuccessful or unsupported events',async()=>{
 const {collectHostedCi}=await import(moduleUrl);
 const mutations:Array<(f:ReturnType<typeof fixture>)=>void>=[
  f=>{f.state.run.repository.id=8;},f=>{f.state.run.repository.full_name='other/repo';},
  f=>{f.state.run.id=12;},f=>{f.state.run.run_attempt=3;},f=>{f.state.attempt.run_attempt=1;},
  f=>{f.state.run.head_sha=HEAD;},f=>{f.state.run.workflow_id=10;},f=>{f.state.run.path='.github/workflows/other.yml';},
  f=>{f.state.run.event='pull_request_target';},f=>{f.state.run.status='in_progress';},f=>{f.state.run.conclusion='failure';},
  f=>{f.state.after.run_attempt=3;},f=>{f.state.policy.workflowSha256='f'.repeat(64);},
  f=>{f.state.policy.receiptWriterSha256='f'.repeat(64);},f=>{f.state.commit.sha=HEAD;},
 ];
 for(const mutate of mutations){const f=fixture();mutate(f);assert.equal((await collectHostedCi(SHA,f.state.policy,f.state.locator,f.reader)).pass,false,mutate.toString());}
});
test('CD-03 every required job/step must be unique, completed and successful regardless of a ciPassed claim',async()=>{
 const {collectHostedCi}=await import(moduleUrl);
 for(const mutate of [
  (f:ReturnType<typeof fixture>)=>{f.state.jobs=[];},
  (f:ReturnType<typeof fixture>)=>{f.state.jobs.push({...f.state.job,id:18});},
  (f:ReturnType<typeof fixture>)=>{f.state.job.run_id=12;},
  (f:ReturnType<typeof fixture>)=>{f.state.job.head_sha=HEAD;},
  (f:ReturnType<typeof fixture>)=>{f.state.job.conclusion='failure';},
 ]){
  const f=fixture();mutate(f);assert.equal((await collectHostedCi(SHA,f.state.policy,f.state.locator,f.reader)).pass,false);
 }
 for(const check of CHECKS)for(const status of ['failure','skipped','missing','duplicate','in_progress']){
  const f=fixture(),index=CHECKS.indexOf(check);
  if(status==='missing')f.state.job.steps.splice(index,1);
  else if(status==='duplicate')f.state.job.steps.push({...f.state.job.steps[index],number:99});
  else if(status==='in_progress')f.state.job.steps[index].status=status;
  else f.state.job.steps[index].conclusion=status;
  assert.equal((await collectHostedCi(SHA,f.state.policy,f.state.locator,f.reader)).pass,false,check+'/'+status);
 }
});
test('CD-03 binds PR head/base and actual tested merge SHA instead of certifying the head as the merge',async()=>{
 const {collectHostedCi}=await import(moduleUrl);const f=fixture(true);
 assert.equal((await collectHostedCi(SHA,f.state.policy,f.state.locator,f.reader)).pass,true);
 assert.equal((await collectHostedCi(HEAD,f.state.policy,f.state.locator,fixture(true).reader)).pass,false);
 for(const change of [
  (f:ReturnType<typeof fixture>)=>{f.state.pull.head.sha='d'.repeat(40);},
  (f:ReturnType<typeof fixture>)=>{f.state.pull.base.sha='d'.repeat(40);},
  (f:ReturnType<typeof fixture>)=>{f.state.pull.merge_commit_sha=HEAD;},
  (f:ReturnType<typeof fixture>)=>{f.state.afterPull.head.sha='d'.repeat(40);},
  (f:ReturnType<typeof fixture>)=>{f.state.commit.parents.reverse();},
  (f:ReturnType<typeof fixture>)=>{f.state.receipt.pullRequest!.mergeSha=HEAD;refresh(f);},
 ]){
  const f=fixture(true);change(f);assert.equal((await collectHostedCi(SHA,f.state.policy,f.state.locator,f.reader)).pass,false,change.toString());
 }
});
test('CD-03 rejects artifact/receipt tampering, stale attempts, unverified booleans and unexpected receipt fields',async()=>{
 const {collectHostedCi}=await import(moduleUrl);
 const mutations:Array<(f:ReturnType<typeof fixture>)=>void>=[
  f=>{f.state.artifact.expired=true;},f=>{f.state.artifact.workflow_run.id=12;},
  f=>{f.state.artifact.workflow_run.repository_id=8;},f=>{f.state.artifact.workflow_run.head_sha=HEAD;},
  f=>{f.state.artifact.name='ci-release-evidence-attempt-1';},f=>{f.state.artifacts.push({...f.state.artifact,id:20});},
  f=>{f.state.artifact.digest='sha256:'+'f'.repeat(64);},
  f=>{f.state.archive=zip(Buffer.from(JSON.stringify(f.state.receipt)),'../other.json');f.state.artifact.digest='sha256:'+hash(f.state.archive);},
  f=>{f.state.receipt.runAttempt=1;refresh(f);},f=>{f.state.receipt.githubRunId='12';refresh(f);},
  f=>{f.state.receipt.gitCommitSha=HEAD;refresh(f);},f=>{f.state.receipt.repository='other/repo';refresh(f);},
  f=>{f.state.receipt.steps[0].status='SKIPPED';refresh(f);},
  f=>{Object.assign(f.state.receipt,{debug:'secret-canary-not-allowed'});refresh(f);},
 ];
 for(const mutate of mutations){const f=fixture();mutate(f);const result=await collectHostedCi(SHA,f.state.policy,f.state.locator,f.reader);
  assert.equal(result.pass,false,mutate.toString());assert.ok(!JSON.stringify(result).includes('secret-canary'));}
});
test('CD-03 reads every jobs/artifacts page, rejects incomplete pages and duplicate identities',async()=>{
 const {collectHostedCi}=await import(moduleUrl);const f=fixture();
 f.state.jobs=[...Array.from({length:100},(_,i)=>({...f.state.job,id:100+i,name:'unrelated-'+i})),f.state.job];
 f.state.artifacts=[...Array.from({length:100},(_,i)=>({...f.state.artifact,id:500+i,name:'unrelated-'+i})),f.state.artifact];
 assert.equal((await collectHostedCi(SHA,f.state.policy,f.state.locator,f.reader)).pass,true);
 assert.ok(f.state.calls.some(path=>path.includes('/jobs?')&&path.endsWith('page=2')));
 assert.ok(f.state.calls.some(path=>path.includes('/artifacts?')&&path.endsWith('page=2')));
 const duplicate=fixture();duplicate.state.jobs.push({...duplicate.state.job,name:'other'});
 assert.equal((await collectHostedCi(SHA,duplicate.state.policy,duplicate.state.locator,duplicate.reader)).pass,false);
 const short=fixture();const reader={...short.reader,async json(path:string){
  if(path.includes('/jobs?'))return {total_count:101,jobs:[short.state.job]};return short.reader.json(path);
 }};
 assert.equal((await collectHostedCi(SHA,short.state.policy,short.state.locator,reader)).pass,false);
});
test('CD-03 transport fixes API origin, uses GET, withholds credentials on CDN and rejects arbitrary redirects/errors',async()=>{
 const {createGitHubReader}=await import(moduleUrl);
 const calls:Array<{url:string;init:RequestInit|undefined}>=[];
 const fetcher:typeof fetch=async(input,init)=>{
  const url=String(input);calls.push({url,init});
  if(url.endsWith('/zip'))return new Response(null,{status:302,headers:{location:'https://fixture.blob.core.windows.net/artifact?private=do-not-log'}});
  if(url.includes('.blob.core.windows.net'))return new Response(new Uint8Array([1,2,3]));
  return Response.json({ok:true});
 };
 const reader=createGitHubReader('secret-token-canary',fetcher);
 await reader.json('/repos/fixture/repo');await reader.archive('fixture/repo',19);
 assert.ok(calls.every(call=>(call.init?.method??'GET')==='GET'));
 assert.equal(new Headers(calls[0].init?.headers).get('authorization'),'Bearer secret-token-canary');
 assert.equal(new Headers(calls.at(-1)!.init?.headers).get('authorization'),null);
 await assert.rejects(()=>reader.json('https://evil.invalid/steal'));
 const evil=createGitHubReader('secret-token-canary',async()=>new Response(null,{status:302,headers:{location:'https://evil.invalid/steal'}}));
 await assert.rejects(()=>evil.archive('fixture/repo',19));
 const denied=createGitHubReader('secret-token-canary',async()=>new Response('secret-token-canary',{status:403}));
 await assert.rejects(()=>denied.json('/repos/fixture/repo'),(error:unknown)=>!String(error).includes('secret-token-canary'));
});

test('CD-03 malformed and oversized API/archive payloads remain unverified without leaking response bodies',async()=>{
 const {collectHostedCi,createGitHubReader}=await import(moduleUrl);
 const f=fixture();f.state.archive=zip(Buffer.from([0xc3,0x28]));f.state.artifact.digest='sha256:'+hash(f.state.archive);
 assert.equal((await collectHostedCi(SHA,f.state.policy,f.state.locator,f.reader)).pass,false);
 const oversized=createGitHubReader(undefined,async()=>new Response(new Uint8Array(1024*1024+1)));
 await assert.rejects(()=>oversized.json('/repos/fixture/repo'),/GITHUB_BODY_TOO_LARGE/);
 const redirected=createGitHubReader(undefined,async()=>new Response(null,{status:302,headers:{location:'https://evil.invalid'}}));
 await assert.rejects(()=>redirected.json('/repos/fixture/repo'),/GITHUB_HTTP_302/);
 const invalid=fixture();invalid.state.policy.repository='../evil';
 assert.equal((await collectHostedCi(SHA,invalid.state.policy,invalid.state.locator,invalid.reader)).pass,false);
 assert.equal(invalid.state.calls.length,0);
});
test('CD-03 CLIs reject missing/invalid policy and do not offer a saved-hosted-result bypass',()=>{
 const script=resolve('scripts/verify-hosted-ci.ts');
 const missing=spawnSync(process.execPath,['--experimental-strip-types',script],{encoding:'utf8'});
 assert.equal(missing.status,1);assert.match(missing.stderr,/HOSTED_INPUTS_REQUIRED/);
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-hosted-cli-'));
 try{
  const policy=join(dir,'policy.json');writeFileSync(policy,JSON.stringify({schema:'forged',pass:true,verified:true}));
  const rejected=spawnSync(process.execPath,['--experimental-strip-types',script,policy,SHA,'11','2'],{
   encoding:'utf8',env:{...process.env,GITHUB_TOKEN:'secret-token-canary'}});
  assert.equal(rejected.status,1);assert.match(rejected.stdout,/HOSTED_POLICY_INVALID/);
  assert.doesNotMatch(rejected.stdout+rejected.stderr,/secret-token-canary/);
  const bypass=spawnSync(process.execPath,['--experimental-strip-types',resolve('scripts/verify-release-evidence.ts'),
   'manifest.json','repo','--hosted-result','forged.json'],{encoding:'utf8'});
  assert.equal(bypass.status,1);assert.match(bypass.stderr,/RELEASE_OPTIONS_INVALID/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
