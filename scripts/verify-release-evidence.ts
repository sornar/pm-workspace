import {readFileSync,realpathSync,statSync} from 'node:fs';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {assembleTrustedReleaseEvidence} from '../server/release-evidence.ts';
import {collectHostedCi,getHostedCiEvidence} from '../server/hosted-ci-provenance.ts';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {evaluateReleaseProvenance,evaluateReleaseEvidenceMatrix,MANDATORY_RELEASE_EVIDENCE,PREFLIGHT_RELEASE_EVIDENCE,STAGE_PREFLIGHT_RELEASE_EVIDENCE,type ReleaseEvidenceRow} from '../src/domain/release-acceptance.ts';

/** Read-only observations with enforced CD-04 exit status. --audit is diagnostic only. */
type Entry={path:string;selected:boolean;bytes:number;sha256:string};
type Manifest={
 source:{candidateCommitSha:string;candidateTreeSha:string};
 selection:{selectedFiles:number;excludedFiles:number};
 fingerprints:{selectedSourceSha256:string};
 entries:Entry[];
};
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const fail=(code:string):never=>{throw new Error(code);};

async function run():Promise<void> {
 // Both inputs are explicit: a clean checkout cannot silently inspect the old deployed snapshot.
 const [manifestPath,repo,...options]=process.argv.slice(2);
 if(!manifestPath||!repo)fail('RELEASE_INPUTS_REQUIRED');
 let mode:'audit'|'stage-preflight'|'preflight'|'enforce'='enforce';
 let bundlePath:string|undefined,hostedPath:string|undefined;
 for(let i=0;i<options.length;i++){
  if(options[i]==='--audit'&&mode==='enforce')mode='audit';
  else if(options[i]==='--stage-preflight'&&mode==='enforce')mode='stage-preflight';
  else if(options[i]==='--preflight'&&mode==='enforce')mode='preflight';
  else if(options[i]==='--evidence'&&!bundlePath&&options[i+1]&&!options[i+1].startsWith('--'))bundlePath=options[++i];
  else if(options[i]==='--hosted-ci'&&!hostedPath&&options[i+1]&&!options[i+1].startsWith('--'))hostedPath=options[++i];
  else fail('RELEASE_OPTIONS_INVALID');
 }
 const manifest:Manifest=(()=>{
  try{return JSON.parse(readFileSync(manifestPath,'utf8')) as Manifest;}
  catch(error){return fail(error instanceof SyntaxError?'MANIFEST_PARSE_FAILED':'MANIFEST_READ_FAILED');}
 })();
 if(!manifest?.source||!manifest?.selection||!manifest?.fingerprints||!Array.isArray(manifest.entries))
  fail('MANIFEST_INVALID');
 const git=(args:string[],input?:string):Buffer=>{
  const result=spawnSync('git',['-C',repo,...args],{input,maxBuffer:32*1024*1024});
  if(result.error||result.status!==0||!Buffer.isBuffer(result.stdout))fail('GIT_READ_FAILED:'+args[0]);
  return result.stdout;
 };
 const text=(args:string[])=>git(args).toString('utf8').trim();
 const commit=text(['rev-parse','HEAD']),tree=text(['rev-parse','HEAD^{tree}']);
 const dirty=text(['status','--porcelain']).length!==0;
 const selected=manifest.entries.filter(x=>x.selected===true).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const excluded=manifest.entries.filter(x=>x.selected===false);
 const names=new Set<string>(),duplicates:string[]=[];
 for(const entry of manifest.entries){
  if(typeof entry.path!=='string'||!entry.path||entry.path.includes('\\')||entry.path.startsWith('/')||entry.path.split('/').includes('..'))fail('MANIFEST_PATH_INVALID');
  if(names.has(entry.path))duplicates.push(entry.path);
  names.add(entry.path);
 }
 const gitFiles=new Map<string,string>();
 for(const item of git(['ls-tree','-r','-z',commit]).toString('utf8').split('\0').filter(Boolean)){
  const match=/^\d+ blob ([a-f0-9]{40})\t(.+)$/s.exec(item);
  if(!match)throw new Error('UNSUPPORTED_GIT_TREE_ENTRY');
  gitFiles.set(match[2],match[1]);
 }
 const missing=selected.filter(x=>!gitFiles.has(x.path));
 const extras=[...gitFiles.keys()].filter(path=>!selected.some(x=>x.path===path));
 const excludedInTree=excluded.filter(x=>gitFiles.has(x.path)).length;
 const requests=selected.map(x=>gitFiles.get(x.path)||'0'.repeat(40)).join('\n')+'\n';
 const result=git(['cat-file','--batch'],requests);
 let offset=0,verified=0;const sourceDigest=createHash('sha256'),mismatches:string[]=[];
 for(const entry of selected){
  const end=result.indexOf(10,offset);
  if(end<0)fail('GIT_BLOB_BATCH_TRUNCATED');
  const header=result.subarray(offset,end).toString('utf8');
  const match=/^[a-f0-9]{40} blob (\d+)$/.exec(header);
  if(!match)throw new Error('GIT_BLOB_NOT_AVAILABLE');
  const size=Number(match[1]),start=end+1,next=start+size;
  if(!Number.isSafeInteger(size)||next>=result.length||result[next]!==10)fail('GIT_BLOB_PAYLOAD_INVALID');
  const blob=result.subarray(start,next),hash=digest(blob);
  if(size===entry.bytes&&hash.toLowerCase()===entry.sha256?.toLowerCase())verified++;
  else mismatches.push(entry.path);
  sourceDigest.update(entry.path+'\0'+hash+'\n');
  offset=next+1;
 }
 if(offset!==result.length)fail('GIT_BLOB_BATCH_TRAILING_BYTES');
 const actualSourceSha256=sourceDigest.digest('hex');
 const decision=evaluateReleaseProvenance({
  candidateCommitSha:manifest.source.candidateCommitSha,candidateTreeSha:manifest.source.candidateTreeSha,
  selectedSourceSha256:manifest.fingerprints.selectedSourceSha256,
  actualCommitSha:commit,actualTreeSha:tree,actualSourceSha256,
  selectedExpected:manifest.selection.selectedFiles,selectedVerified:verified,
  excludedExpected:manifest.selection.excludedFiles,excludedInTree,gitWorktreeDirty:dirty,
 });
 if(duplicates.length)decision.reasons.push('DUPLICATE_MANIFEST_PATHS');
 if(missing.length)decision.reasons.push('MISSING_GIT_PATHS');
 if(extras.length)decision.reasons.push('UNMANIFESTED_GIT_PATHS');
 if(selected.length!==manifest.selection.selectedFiles||excluded.length!==manifest.selection.excludedFiles)
  decision.reasons.push('MANIFEST_SELECTION_COUNT_MISMATCH');
 decision.pass=decision.reasons.length===0;
 const readJson=(path:string):unknown=>{
  if(statSync(path).size>1024*1024)fail('EVIDENCE_FILE_TOO_LARGE');
  return JSON.parse(readFileSync(path,'utf8')) as unknown;
 };
 let hostPolicy:unknown=null,bundle:unknown=null;
 const trustFile=process.env.SMARTKPI_RELEASE_TRUST_FILE;
 const within=(parent:string,child:string)=>{
  const path=relative(parent,child);return path===''||(path!=='..'&&!path.startsWith('..'+sep)&&!isAbsolute(path));
 };
 try{
  if(trustFile){
   if(!isAbsolute(trustFile))fail('TRUST_FILE_MUST_BE_ABSOLUTE');
   const realTrustFile=realpathSync(trustFile);
   // A candidate/bundle must not appoint its own PM or verification authority.
   if(within(realpathSync(resolve(repo)),realTrustFile)||within(realpathSync(process.cwd()),realTrustFile))
    fail('TRUST_FILE_INSIDE_SOURCE_REJECTED');
   if(bundlePath&&realTrustFile===realpathSync(bundlePath))fail('TRUST_FILE_IS_BUNDLE');
   hostPolicy=readJson(realTrustFile);
  }
  if(bundlePath)bundle=readJson(bundlePath);
 }catch(error){
  const message=error instanceof Error?error.message:'';
  fail(/^(TRUST_|EVIDENCE_FILE_)[A-Z_]+$/.test(message)?message:'EVIDENCE_INPUT_READ_OR_PARSE_FAILED');
 }
 const assembled=assembleTrustedReleaseEvidence(commit,bundle,hostPolicy);
 const policy=hostPolicy&&typeof hostPolicy==='object'&&!Array.isArray(hostPolicy)
  ?(hostPolicy as Record<string,unknown>).hostedCi:null;
 let locator:unknown=null;
 if(hostedPath){try{locator=readJson(hostedPath);}catch{fail('HOSTED_LOCATOR_READ_OR_PARSE_FAILED');}}
 const hosted=await collectHostedCi(commit,policy,locator);
 const hostedRow=getHostedCiEvidence(hosted);
 const supplied:ReleaseEvidenceRow[]=[{
  stage:'LOCAL',check:'PROVENANCE',candidateSha:commit,
  status:decision.pass?'PASS':'FAIL',verified:decision.pass,evidenceReference:decision.pass?'git:'+commit:undefined,
 },...assembled.rows,...(hostedRow?[hostedRow]:[])];
 const staging=mode==='stage-preflight';
 const required=staging?STAGE_PREFLIGHT_RELEASE_EVIDENCE:mode==='preflight'?PREFLIGHT_RELEASE_EVIDENCE:MANDATORY_RELEASE_EVIDENCE;
 const rows=staging?supplied.filter(row=>required.some(requirement=>requirement.stage===row.stage&&requirement.check===row.check)):supplied;
 const matrix=evaluateReleaseEvidenceMatrix(commit,rows,required);
 const gatesPassed=decision.pass&&assembled.pass&&hosted.pass&&matrix.pass;
 const readyToPromote=mode==='preflight'&&gatesPassed;
 const releaseReady=mode==='enforce'&&gatesPassed;
 console.log(JSON.stringify({
  schema:'smartkpi.release-verification.v4',mode,
  provenance:{...decision,gitCommitSha:commit,gitTreeSha:tree,selectedSourceSha256:actualSourceSha256,
   selectedCount:selected.length,verifiedCount:verified,excludedCount:excluded.length,
   excludedInTree,unmanifestedPaths:extras.length,dirtyCandidateRepository:dirty,
   // No raw file contents, private signature images, or credentials are emitted.
   mismatchedPathCount:mismatches.length},
  trustedEvidence:{pass:assembled.pass,reasons:assembled.reasons,acceptedCount:assembled.rows.length},
  hostedCi:hosted,
  evidenceMatrix:matrix,...(staging?{stageEvidenceReady:gatesPassed}:{}),readyToPromote,releaseReady,
 }));
 if(!decision.pass||(mode!=='audit'&&!gatesPassed))process.exitCode=1;
}
try{await run();}catch(error){
 console.error(JSON.stringify({status:'FAIL',code:error instanceof Error?error.message:'UNKNOWN_VERIFICATION_ERROR'}));
 process.exitCode=1;
}
