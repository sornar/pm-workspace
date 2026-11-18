import {readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {relative} from 'node:path';
import {ACTIVE_SMARTKPI_RELEASE_POLICY,evaluateReleaseProvenance,evaluateReleaseEvidenceMatrix,getLocalAutomatedAcceptanceDiagnostic,type ReleaseEvidenceRow,type ReleaseEvidenceStage} from '../src/domain/release-acceptance.ts';

/** Read-only REL-01/REL-02 audit. Never writes to Git, the manifest, or production. */
type Entry={path:string;selected:boolean;bytes:number;sha256:string};
type Manifest={
 source:{candidateCommitSha:string;candidateTreeSha:string};
 selection:{selectedFiles:number;excludedFiles:number};
 fingerprints:{selectedSourceSha256:string};
 entries:Entry[];
};
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const fail=(code:string):never=>{throw new Error(code);};

function run():void {
 // Both inputs are explicit: a clean checkout cannot silently inspect the old deployed snapshot.
 const [manifestPath,repo]=process.argv.slice(2);
 if(!manifestPath||!repo||process.argv.length!==4)fail('RELEASE_INPUTS_REQUIRED');
 const manifest:Manifest=(()=>{
  try{return JSON.parse(readFileSync(manifestPath,'utf8')) as Manifest;}
  catch(error){return fail(error instanceof SyntaxError?'MANIFEST_PARSE_FAILED':'MANIFEST_READ_FAILED');}
 })();
 if(!manifest?.source||!manifest?.selection||!manifest?.fingerprints||!Array.isArray(manifest.entries))
  fail('MANIFEST_INVALID');
 const gitEnv:NodeJS.ProcessEnv={...process.env};
 for(const key of Object.keys(gitEnv))if(/^GIT_/i.test(key))delete gitEnv[key];
 Object.assign(gitEnv,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'});
 const git=(args:string[],input?:string):Buffer=>{
  const result=spawnSync('git',['-C',repo,'-c','core.fsmonitor=false',...args],{env:gitEnv,input,maxBuffer:32*1024*1024});
  if(result.error||result.status!==0||!Buffer.isBuffer(result.stdout))fail('GIT_READ_FAILED:'+args[0]);
  return result.stdout;
 };
 const text=(args:string[])=>git(args).toString('utf8').trim();
 // Git can find a parent repository even when the requested folder is not a checkout.
 const worktree=git(['rev-parse','--show-toplevel']).toString('utf8').replace(/\r?\n$/,'');
 let pathsMatch:boolean;
 try{pathsMatch=relative(realpathSync.native(repo),realpathSync.native(worktree))==='';}
 catch{return fail('GIT_WORKTREE_PATH_INVALID');}
 if(!pathsMatch)fail('GIT_WORKTREE_ROOT_MISMATCH');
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
 const required:{stage:ReleaseEvidenceStage;check:string}[]=[
  {stage:'LOCAL',check:'PROVENANCE'},{stage:'LOCAL',check:'UNIT'},{stage:'LOCAL',check:'TYPECHECK'},
  {stage:'LOCAL',check:'BUILD'},{stage:'HOSTED_CI',check:'VERIFY'},
  {stage:'HOSTED_ACCEPTANCE',check:'REVIEWED_EXECUTABLE_INVENTORY'},
  {stage:'HOSTED_ACCEPTANCE',check:'PROTECTED_OBSERVER_RUN'},
  {stage:'HOSTED_ACCEPTANCE',check:'ARTIFACT_DEPLOYMENT_BINDING'},
  {stage:'HOSTED_ACCEPTANCE',check:'ALL_WRITER_BOUNDARY'},
  {stage:'HOSTED_ACCEPTANCE',check:'RECOVERY_ROLLBACK'},
  {stage:'PRODUCTION',check:'ALIAS'},
 ];
 const supplied:ReleaseEvidenceRow[]=[{
  stage:'LOCAL',check:'PROVENANCE',candidateSha:commit,
  status:decision.pass?'PASS':'FAIL',verified:decision.pass,evidenceReference:decision.pass?'git:'+commit:undefined,
 }];
 const matrix=evaluateReleaseEvidenceMatrix(commit,supplied,required);
 const automatedAcceptance=getLocalAutomatedAcceptanceDiagnostic();
 const releaseReady=decision.pass&&matrix.pass&&automatedAcceptance.releaseReady;
 console.log(JSON.stringify({
  schema:'smartkpi.rel01-rel02.readonly.v2',
  provenance:{...decision,gitCommitSha:commit,gitTreeSha:tree,selectedSourceSha256:actualSourceSha256,
   selectedCount:selected.length,verifiedCount:verified,excludedCount:excluded.length,
   excludedInTree,unmanifestedPaths:extras.length,dirtyCandidateRepository:dirty,
   // No raw file contents, private signature images, or credentials are emitted.
   mismatchedPathCount:mismatches.length},
  policy:ACTIVE_SMARTKPI_RELEASE_POLICY,evidenceMatrix:matrix,automatedAcceptance,releaseReady,
  note:'Local provenance does not establish protected automated acceptance, hosted CI, no-gap recovery, or Production approval.',
 }));
 if(!releaseReady)process.exitCode=1;
}
try{run();}catch(error){
 console.error(JSON.stringify({status:'FAIL',code:error instanceof Error?error.message:'UNKNOWN_VERIFICATION_ERROR'}));
 process.exitCode=1;
}
