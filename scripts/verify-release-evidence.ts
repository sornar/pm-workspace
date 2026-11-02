import {closeSync,fstatSync,lstatSync,openSync,readFileSync,readSync,realpathSync,statSync} from 'node:fs';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {assembleTrustedReleaseEvidence} from '../server/release-evidence.ts';
import {collectHostedCi,getHostedCiEvidence} from '../server/hosted-ci-provenance.ts';
import {collectProductionObservation} from '../server/production-observation.ts';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {evaluateReleaseProvenance,evaluateReleaseEvidenceMatrix,MANDATORY_RELEASE_EVIDENCE,type ReleaseEvidenceRow} from '../src/domain/release-acceptance.ts';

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
const within=(parent:string,child:string)=>{
 const path=relative(parent,child);return path===''||(path!=='..'&&!path.startsWith('..'+sep)&&!isAbsolute(path));
};
const safePath=(path:string)=>!isAbsolute(path)&&!path.includes('\\')&&!path.includes(':')
 &&!path.split('/').some(part=>!part||part==='.'||part==='..'||part.toLowerCase()==='.git');
/** Git's cached stat data and special index flags do not prove worktree bytes. */
function worktreeBytesMatch(root:string,path:string,expected:Buffer):boolean {
 try{
  const file=resolve(root,path),real=realpathSync(file),fileStat=lstatSync(file);
  if(!within(root,real)||!fileStat.isFile()||fileStat.isSymbolicLink()||fileStat.size!==expected.length)return false;
  const fd=openSync(file,'r');
  try{
   const opened=fstatSync(fd);if(!opened.isFile()||opened.size!==expected.length)return false;
   const actual=Buffer.allocUnsafe(expected.length);let offset=0;
   while(offset<actual.length){const count=readSync(fd,actual,offset,actual.length-offset,offset);if(count<=0)return false;offset+=count;}
   return readSync(fd,Buffer.allocUnsafe(1),0,1,actual.length)===0&&actual.equals(expected);
  }finally{closeSync(fd);}
 }catch{return false;}
}
function safeIndexFlags(value:Buffer):boolean {
 if(value.length===0||value[value.length-1]!==0)return false;
 let start=0;
 for(let i=0;i<value.length;i++)if(value[i]===0){
  if(i<=start+2||value[start]!==0x48||value[start+1]!==0x20)return false;
  start=i+1;
 }
 return start===value.length;
}
function indexMatchesTree(value:Buffer,tree:Map<string,{mode:string;oid:string}>):boolean {
 try{
  const listing=new TextDecoder('utf-8',{fatal:true}).decode(value);
  if(!listing||!listing.endsWith('\0'))return false;
  const names=new Set<string>();
  for(const item of listing.slice(0,-1).split('\0')){
   const match=/^(100644|100755) ([a-f0-9]{40}) 0\t(.+)$/s.exec(item);if(!match)return false;
   const [,mode,oid,path]=match,entry=tree.get(path);
   if(!safePath(path)||names.has(path)||!entry||entry.mode!==mode||entry.oid!==oid)return false;
   names.add(path);
  }
  return names.size===tree.size;
 }catch{return false;}
}

async function run():Promise<void> {
 const verificationStartedMs=Date.now();
 // Both inputs are explicit: a clean checkout cannot silently inspect the old deployed snapshot.
 const [manifestPath,repo,...options]=process.argv.slice(2);
 if(!manifestPath||!repo)fail('RELEASE_INPUTS_REQUIRED');
 let audit=false,bundlePath:string|undefined,hostedPath:string|undefined;
 for(let i=0;i<options.length;i++){
  if(options[i]==='--audit'&&!audit)audit=true;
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
 let gitCwd=repo;
 const gitEnv={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'};
 const git=(args:string[],input?:string):Buffer=>{
  const result=spawnSync('git',['-C',gitCwd,...args],{input,env:gitEnv,timeout:60000,maxBuffer:32*1024*1024,windowsHide:true});
  if(result.error||result.status!==0||!Buffer.isBuffer(result.stdout))fail('GIT_READ_FAILED:'+args[0]);
  return result.stdout;
 };
 const text=(args:string[])=>git(args).toString('utf8').trim();
 const rootOutput=git(['rev-parse','--show-toplevel']).toString('utf8').replace(/\r?\n$/,'');
 const candidateRoot=realpathSync(rootOutput),requestedRepo=realpathSync(resolve(repo));
 if(!within(candidateRoot,requestedRepo))fail('CANDIDATE_ROOT_MISMATCH');
 gitCwd=candidateRoot;
 const commit=text(['rev-parse','HEAD']),tree=text(['rev-parse','HEAD^{tree}']);
 const flagsBefore=git(['ls-files','-v','-z']),indexBefore=git(['ls-files','--stage','-z']);
 const statusBefore=git(['status','--porcelain=v1','-z']).length!==0;
 const selected=manifest.entries.filter(x=>x.selected===true).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const excluded=manifest.entries.filter(x=>x.selected===false);
 const names=new Set<string>(),duplicates:string[]=[];
 for(const entry of manifest.entries){
  if(typeof entry.path!=='string'||!entry.path||!safePath(entry.path))fail('MANIFEST_PATH_INVALID');
  if(names.has(entry.path))duplicates.push(entry.path);
  names.add(entry.path);
 }
 const gitFiles=new Map<string,{mode:string;oid:string}>();
 const listing=new TextDecoder('utf-8',{fatal:true}).decode(git(['ls-tree','--full-tree','-r','-z',commit]));
 if(!listing||!listing.endsWith('\0'))fail('GIT_TREE_INVALID');
 for(const item of listing.slice(0,-1).split('\0')){
  const match=/^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/s.exec(item);
  if(!match)throw new Error('UNSUPPORTED_GIT_TREE_ENTRY');
  if(!safePath(match[3])||gitFiles.has(match[3]))fail('GIT_TREE_PATH_INVALID');
  gitFiles.set(match[3],{mode:match[1],oid:match[2]});
 }
 const missing=selected.filter(x=>!gitFiles.has(x.path));
 const extras=[...gitFiles.keys()].filter(path=>!selected.some(x=>x.path===path));
 const excludedInTree=excluded.filter(x=>gitFiles.has(x.path)).length;
 const requests=selected.map(x=>gitFiles.get(x.path)?.oid||'0'.repeat(40)).join('\n')+'\n';
 const result=git(['cat-file','--batch'],requests);
 let offset=0,verified=0,worktreeMismatches=0;const sourceDigest=createHash('sha256'),mismatches:string[]=[];
 for(const entry of selected){
  const end=result.indexOf(10,offset);
  if(end<0)fail('GIT_BLOB_BATCH_TRUNCATED');
  const header=result.subarray(offset,end).toString('utf8');
  const match=/^([a-f0-9]{40}) blob (\d+)$/.exec(header);
  if(!match||match[1]!==gitFiles.get(entry.path)?.oid)throw new Error('GIT_BLOB_NOT_AVAILABLE');
  const size=Number(match[2]),start=end+1,next=start+size;
  if(!Number.isSafeInteger(size)||size<0||size>32*1024*1024||next>=result.length||result[next]!==10)fail('GIT_BLOB_PAYLOAD_INVALID');
  const blob=result.subarray(start,next),hash=digest(blob);
  if(size===entry.bytes&&hash.toLowerCase()===entry.sha256?.toLowerCase())verified++;
  else mismatches.push(entry.path);
  if(!worktreeBytesMatch(candidateRoot,entry.path,blob))worktreeMismatches++;
  sourceDigest.update(entry.path+'\0'+hash+'\n');
  offset=next+1;
 }
 if(offset!==result.length)fail('GIT_BLOB_BATCH_TRAILING_BYTES');
 const flagsAfter=git(['ls-files','-v','-z']),indexAfter=git(['ls-files','--stage','-z']);
 const statusAfter=git(['status','--porcelain=v1','-z']).length!==0;
 const stable=commit===text(['rev-parse','HEAD'])&&tree===text(['rev-parse','HEAD^{tree}'])
  &&flagsBefore.equals(flagsAfter)&&indexBefore.equals(indexAfter);
 const flagsValid=safeIndexFlags(flagsBefore)&&safeIndexFlags(flagsAfter);
 const indexValid=indexMatchesTree(indexBefore,gitFiles)&&indexMatchesTree(indexAfter,gitFiles);
 const dirty=statusBefore||statusAfter||!stable||!flagsValid||!indexValid||worktreeMismatches>0;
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
 if(!flagsValid)decision.reasons.push('GIT_INDEX_FLAGS_UNSUPPORTED');
 if(!indexValid)decision.reasons.push('GIT_INDEX_ENTRIES_MISMATCH');
 if(!stable)decision.reasons.push('GIT_REPOSITORY_STATE_CHANGED');
 if(worktreeMismatches)decision.reasons.push('GIT_WORKTREE_BYTES_MISMATCH');
 if(selected.length!==manifest.selection.selectedFiles||excluded.length!==manifest.selection.excludedFiles)
  decision.reasons.push('MANIFEST_SELECTION_COUNT_MISMATCH');
 decision.pass=decision.reasons.length===0;
 const readJson=(path:string):unknown=>{
  if(statSync(path).size>1024*1024)fail('EVIDENCE_FILE_TOO_LARGE');
  return JSON.parse(readFileSync(path,'utf8')) as unknown;
 };
 let hostPolicy:unknown=null,bundle:unknown=null;
 const trustFile=process.env.SMARTKPI_RELEASE_TRUST_FILE;
 try{
  if(trustFile){
   if(!isAbsolute(trustFile))fail('TRUST_FILE_MUST_BE_ABSOLUTE');
   const realTrustFile=realpathSync(trustFile);
   // A candidate/bundle must not appoint its own PM or verification authority.
   if(within(candidateRoot,realTrustFile)||within(realpathSync(process.cwd()),realTrustFile))
    fail('TRUST_FILE_INSIDE_SOURCE_REJECTED');
   if(bundlePath&&realTrustFile===realpathSync(bundlePath))fail('TRUST_FILE_IS_BUNDLE');
   hostPolicy=readJson(realTrustFile);
  }
  if(bundlePath)bundle=readJson(bundlePath);
 }catch(error){
  const message=error instanceof Error?error.message:'';
  fail(/^(TRUST_|EVIDENCE_FILE_)[A-Z_]+$/.test(message)?message:'EVIDENCE_INPUT_READ_OR_PARSE_FAILED');
 }
 const policy=hostPolicy&&typeof hostPolicy==='object'&&!Array.isArray(hostPolicy)
  ?(hostPolicy as Record<string,unknown>).hostedCi:null;
 let locator:unknown=null;
 if(hostedPath){try{locator=readJson(hostedPath);}catch{fail('HOSTED_LOCATOR_READ_OR_PARSE_FAILED');}}
 const hosted=await collectHostedCi(commit,policy,locator);
 const hostedRow=getHostedCiEvidence(hosted);
 const productionObservation=await collectProductionObservation();
 const assembled=assembleTrustedReleaseEvidence(commit,bundle,hostPolicy,{startMs:verificationStartedMs});
 const supplied:ReleaseEvidenceRow[]=[{
  stage:'LOCAL',check:'PROVENANCE',candidateSha:commit,
  status:decision.pass?'PASS':'FAIL',verified:decision.pass,evidenceReference:decision.pass?'git:'+commit:undefined,
 },...assembled.rows,...(hostedRow?[hostedRow]:[])];
 const matrix=evaluateReleaseEvidenceMatrix(commit,supplied,MANDATORY_RELEASE_EVIDENCE);
 const releaseReady=decision.pass&&assembled.pass&&hosted.pass&&productionObservation.pass&&matrix.pass;
 console.log(JSON.stringify({
  schema:'smartkpi.release-verification.v3',mode:audit?'audit':'enforce',
  provenance:{...decision,gitCommitSha:commit,gitTreeSha:tree,selectedSourceSha256:actualSourceSha256,
   selectedCount:selected.length,verifiedCount:verified,excludedCount:excluded.length,
   excludedInTree,unmanifestedPaths:extras.length,dirtyCandidateRepository:dirty,
   // No raw file contents, private signature images, or credentials are emitted.
   mismatchedPathCount:mismatches.length},
  trustedEvidence:{pass:assembled.pass,reasons:assembled.reasons,acceptedCount:assembled.rows.length},
  hostedCi:hosted,productionObservation,
  evidenceMatrix:matrix,releaseReady,
  note:'Local provenance does not establish hosted CI, signed PM UAT, or canonical Production approval.',
 }));
 if(!decision.pass||(!audit&&!releaseReady))process.exitCode=1;
}
try{await run();}catch(error){
 console.error(JSON.stringify({status:'FAIL',code:error instanceof Error?error.message:'UNKNOWN_VERIFICATION_ERROR'}));
 process.exitCode=1;
}
