import {createHash} from 'node:crypto';
import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {isAbsolute,join,relative,resolve,sep} from 'node:path';
import {spawnSync} from 'node:child_process';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {ESLint,type Linter} from 'eslint';

export interface GitEntry {path:string;mode:'100644'|'100755';oid:string;sha256:string;}
export interface GitSnapshot {commitSha:string;treeSha:string;indexSha256:string;entries:GitEntry[];}
export interface LintRow {path:string;errors:number;warnings:number;unsupported?:boolean;}
interface LintPolicyBase {
 repository:{name:string;id:number};candidateSha:string;baselineSha:string;
 criticalPaths:string[];lintPaths:string[];
 nonCodeDispositions:Array<{path:string;reason:string;evidenceReference:string}>;
 configSha256:string;lockfileSha256:string;toolchainSha256:string;
}
export type LintPolicy=LintPolicyBase&(
 {schema:'smartkpi.lint-observation-policy.v1'}|
 {schema:'smartkpi.lint-observation-policy.v2';browserProfileSourceSha256:string;browserProfileSha256:string}
);
interface BrowserProfilePins {sourceSha256:string;profileSha256:string;}
export interface ObservationAdapters {
 snapshot(root:string,expectedSha:string):Promise<GitSnapshot>;
 isAncestor(root:string,baselineSha:string,candidateSha:string):Promise<boolean>;
 discover(root:string,paths:string[]):Promise<string[]>;
 lint(root:string,paths:string[]):Promise<LintRow[]>;
 hostIdentity():Promise<{hostVerified:boolean;repositoryVerified:boolean}>;
 profileIdentity?():Promise<BrowserProfilePins|null>;
}
export interface LintCounts {errors:number;warnings:number;baselineWarnings:number;changedWarnings:number;releaseCriticalWarnings:number;}
export interface LintObservation {
 schema:'smartkpi.lint-observation.v1';status:'OBSERVED'|'FAIL'|'UNVERIFIED';
 candidateSha:string;baselineSha:string;lint:LintCounts|null;evidence:null;
 policySha256:string|null;claimedToolchainSha256:string|null;
 provenance:{baselineTreeSha:string;candidateTreeSha:string;baselineSourceSha256:string;candidateSourceSha256:string;baselineFiles:number;candidateFiles:number}|null;
 inventory:{baselinePaths:string[];candidatePaths:string[];criticalPaths:string[]}|null;
 diagnostics:{errors:number|null;warnings:number|null;baselineWarnings:number|null;changedWarnings:number|null;releaseCriticalWarnings:number|null};
 changedPaths:Array<{path:string;kind:'added'|'modified'|'deleted'}>;missingCoverage:string[];reasons:string[];
}
export interface GitTreeEntry {mode:'100644'|'100755';oid:string;path:string;}
function awaitWorkerArray(worker:Worker,timeoutMs:number,field:'rows'|'paths'):Promise<unknown[]> {
 return new Promise((resolve,reject)=>{
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>180000){worker.unref();void worker.terminate().catch(()=>{});reject(new Error('ANALYZER_FAILED'));return;}
  let finished=false;
  const timer=setTimeout(()=>finish(new Error('ANALYZER_TIMEOUT')),timeoutMs);
  function finish(error:Error|null,rows?:unknown[]){
   if(finished)return;finished=true;clearTimeout(timer);worker.unref();void worker.terminate().catch(()=>{});
   if(error)reject(error);else resolve(rows??[]);
  }
  worker.once('message',(message:unknown)=>{
   try{
    const json=JSON.stringify(message);
    if(!json||Buffer.byteLength(json,'utf8')>4*1024*1024||!record(message))throw new Error('invalid');
    if(message.ok===false){finish(new Error('ANALYZER_FAILED'));return;}
    const rows=message[field];
    if(message.ok!==true||!Array.isArray(rows)||rows.length>10000)throw new Error('invalid');
    finish(null,rows);
   }catch{finish(new Error('ANALYZER_RESULT_INVALID'));}
  });
  worker.once('error',()=>finish(new Error('ANALYZER_FAILED')));
  worker.once('exit',()=>finish(new Error('ANALYZER_FAILED')));
 });
}
export function awaitAnalyzerWorker(worker:Worker,timeoutMs:number):Promise<LintRow[]> {
 return awaitWorkerArray(worker,timeoutMs,'rows') as Promise<LintRow[]>;
}
export function awaitInventoryWorker(worker:Worker,timeoutMs:number):Promise<string[]> {
 return awaitWorkerArray(worker,timeoutMs,'paths') as Promise<string[]>;
}
export type GitRunner=(cwd:string,args:string[],input?:Buffer)=>{status:number|null;stdout:Buffer};
export interface LocalAdapterOptions {collectorRoot:string;configPath:string;configSha256:string;lockfileSha256:string;browserProfileSourceSha256?:string;browserProfileSha256?:string;gitRunner?:GitRunner;}

const record=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(key=>Object.hasOwn(v,key));
const sha40=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const sha256=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const noControl=(value:string)=>[...value].every(character=>{const code=character.charCodeAt(0);return code>31&&code!==127;});
const text=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=2000&&noControl(v);
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=1_000_000;
const safePath=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=1000&&!v.startsWith('/')&&noControl(v)&&!/[\\:<>"|?*]/.test(v)
 &&v.split('/').every(part=>!!part&&part!=='.'&&part!=='..'&&part.toLowerCase()!=='.git'&&!/[. ]$/.test(part)
  &&! /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part));
const uniquePaths=(items:unknown,allowEmpty=false):items is string[]=>Array.isArray(items)&&items.length<=10000&&(allowEmpty||items.length>0)
 &&items.every(safePath)&&new Set(items.map(item=>item.toLowerCase())).size===items.length;
const nonCode=(path:string)=>/\.(?:md|css)$/i.test(path);
const emptyDiagnostics=()=>({errors:null,warnings:null,baselineWarnings:null,changedWarnings:null,releaseCriticalWarnings:null});

function nulRecords(data:Buffer):string[] {
 if(!Buffer.isBuffer(data)||!data.length||data.length>32*1024*1024||data[data.length-1]!==0)throw new Error('GIT_DATA_INVALID');
 const decoded=new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,-1));
 const records=decoded.split('\0');if(records.length>10000||records.some(value=>!value))throw new Error('GIT_DATA_INVALID');
 return records;
}
export function parseGitTree(data:Buffer):GitTreeEntry[] {
 const entries:GitTreeEntry[]=[],seen=new Set<string>();
 for(const row of nulRecords(data)){
  const match=/^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/s.exec(row);
  if(!match||!safePath(match[3])||seen.has(match[3].toLowerCase()))throw new Error('GIT_TREE_INVALID');
  seen.add(match[3].toLowerCase());entries.push({mode:match[1] as GitTreeEntry['mode'],oid:match[2],path:match[3]});
 }
 return entries;
}
export function gitIndexMatchesTree(tree:GitTreeEntry[],index:Buffer,flags:Buffer):boolean {
 try{
  const expected=new Map(tree.map(e=>[e.path,e]));
  if(expected.size!==tree.length)return false;
  const indexed=nulRecords(index),tags=nulRecords(flags);
  if(indexed.length!==tree.length||tags.length!==tree.length)return false;
  const indexSeen=new Set<string>(),flagSeen=new Set<string>();
  for(const row of indexed){
   const match=/^(100644|100755) ([a-f0-9]{40}) 0\t(.+)$/s.exec(row);
   if(!match||indexSeen.has(match[3]))return false;
   const item=expected.get(match[3]);if(!item||item.mode!==match[1]||item.oid!==match[2])return false;
   indexSeen.add(match[3]);
  }
  for(const row of tags){if(!row.startsWith('H '))return false;const path=row.slice(2);if(!expected.has(path)||flagSeen.has(path))return false;flagSeen.add(path);}
  return true;
 }catch{return false;}
}
export function parseGitBlobs(tree:GitTreeEntry[],data:Buffer):Map<string,Buffer> {
 if(!Buffer.isBuffer(data)||data.length>64*1024*1024)throw new Error('GIT_BLOBS_INVALID');
 const result=new Map<string,Buffer>();let offset=0;
 for(const entry of tree){
  const end=data.indexOf(10,offset);if(end<0||end-offset>128)throw new Error('GIT_BLOBS_INVALID');
  const header=/^([a-f0-9]{40}) blob (0|[1-9]\d*)$/.exec(data.subarray(offset,end).toString('ascii'));
  if(!header||header[1]!==entry.oid)throw new Error('GIT_BLOBS_INVALID');
  const size=Number(header[2]),start=end+1,next=start+size;
  if(!Number.isSafeInteger(size)||size>16*1024*1024||next>=data.length||data[next]!==10||result.has(entry.path))throw new Error('GIT_BLOBS_INVALID');
  const bytes=data.subarray(start,next),oid=createHash('sha1').update(`blob ${size}\0`).update(bytes).digest('hex');
  if(oid!==entry.oid)throw new Error('GIT_BLOBS_INVALID');
  result.set(entry.path,Buffer.from(bytes));offset=next+1;
 }
 if(offset!==data.length)throw new Error('GIT_BLOBS_INVALID');
 return result;
}

const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
function sourceDigest(entries:GitEntry[]):string {
 const hash=createHash('sha256');for(const entry of entries)hash.update(entry.path+'\0'+entry.sha256+'\n');return hash.digest('hex');
}
function inside(root:string,target:string):boolean {
 const path=relative(root,target);return path===''||(!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep));
}
function regularFile(path:string,maxBytes:number):Buffer {
 const stat=lstatSync(path);if(!stat.isFile()||stat.size>maxBytes)throw new Error('FILE_INVALID');
 const fd=openSync(path,'r');
 try{
  const opened=fstatSync(fd);if(!opened.isFile()||opened.size!==stat.size)throw new Error('FILE_INVALID');
  const bytes=Buffer.alloc(opened.size);let offset=0;
  while(offset<bytes.length){const n=readSync(fd,bytes,offset,bytes.length-offset,offset);if(n<=0)throw new Error('FILE_INVALID');offset+=n;}
  if(readSync(fd,Buffer.alloc(1),0,1,bytes.length)!==0)throw new Error('FILE_INVALID');
  return bytes;
 }finally{closeSync(fd);}
}
function trackedFile(root:string,path:string):Buffer {
 if(!safePath(path))throw new Error('PATH_INVALID');
 let current=root;const parts=path.split('/');
 for(let i=0;i<parts.length;i++){
  current=join(current,parts[i]);const stat=lstatSync(current);
  if(stat.isSymbolicLink()||(i<parts.length-1&&!stat.isDirectory())||(i===parts.length-1&&!stat.isFile()))throw new Error('PATH_INVALID');
 }
 if(!inside(root,realpathSync(current)))throw new Error('PATH_INVALID');
 return regularFile(current,16*1024*1024);
}
async function loadBrowserProfile(collectorRoot:string,pins:BrowserProfilePins){
 try{
  const file=join(collectorRoot,'server','release-lint-browser-profile.ts');
  const moduleFile=fileURLToPath(new URL('./release-lint-browser-profile.ts',import.meta.url));
  if(!inside(collectorRoot,realpathSync(file))||realpathSync(file)!==realpathSync(moduleFile)
   ||digest(regularFile(file,1024*1024))!==pins.sourceSha256)throw new Error('mismatch');
  const profileModule=await import('./release-lint-browser-profile.ts');
  if(realpathSync(profileModule.browserProfileSourcePath())!==realpathSync(file))throw new Error('mismatch');
  const profile=profileModule.createBrowserLintProfile();
  if(profileModule.browserProfileSha256(profile)!==pins.profileSha256)throw new Error('mismatch');
  return profile;
 }catch{throw new Error('ANALYZER_CONFIG_MISMATCH');}
}
function defaultGit(cwd:string,args:string[],input?:Buffer):{status:number|null;stdout:Buffer} {
 const allowed=new Set(['PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','SYSTEMDRIVE']);
 const env:NodeJS.ProcessEnv={NODE_ENV:'test',...Object.fromEntries(Object.entries(process.env).filter(([key])=>allowed.has(key.toUpperCase())))};
 Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'});
 const child=spawnSync('git',['--no-optional-locks','--no-replace-objects','-c','core.fsmonitor=false',...args],
  {cwd,env,input,timeout:30000,maxBuffer:64*1024*1024,windowsHide:true});
 return {status:child.status,stdout:Buffer.isBuffer(child.stdout)?child.stdout:Buffer.alloc(0)};
}
function activeRule(value:unknown):boolean {
 const severity=Array.isArray(value)?value[0]:value;
 return severity===1||severity===2||severity==='warn'||severity==='error';
}
function analyzerEngines(root:string,configPath:string,browserConfig?:Linter.Config[]):ESLint[] {
 const engines=[new ESLint({cwd:root,overrideConfigFile:configPath,cache:false,allowInlineConfig:false})];
 if(browserConfig)engines.push(new ESLint({cwd:root,overrideConfigFile:true,overrideConfig:browserConfig,ignore:false,cache:false,fix:false,allowInlineConfig:false}));
 return engines;
}
async function selectedAnalyzer(engines:ESLint[],file:string):Promise<number> {
 let selected=-1;
 for(let i=0;i<engines.length;i++){
  const config:unknown=await engines[i].calculateConfigForFile(file);
  if(!await engines[i].isPathIgnored(file)&&record(config)&&record(config.rules)&&Object.values(config.rules).some(activeRule)){
   if(selected!==-1)throw new Error('ANALYZER_PROFILE_OVERLAP');selected=i;
  }
 }
 return selected;
}
async function discoverInWorker(root:string,paths:string[],configPath:string,browserConfig?:Linter.Config[]):Promise<string[]> {
 const engines=analyzerEngines(root,configPath,browserConfig),configured:string[]=[];
 for(const path of paths){
  const file=resolve(root,path);if(!inside(root,file))throw new Error('ANALYZER_PATH_INVALID');
  if(await selectedAnalyzer(engines,file)!==-1)configured.push(path);
 }
 return configured;
}
async function lintInWorker(root:string,paths:string[],configPath:string,browserConfig?:Linter.Config[]):Promise<LintRow[]> {
 const engines=analyzerEngines(root,configPath,browserConfig),supported=engines.map(()=>[] as string[]),rows:LintRow[]=[];
 for(const path of paths){
  const file=resolve(root,path);if(!inside(root,file))throw new Error('ANALYZER_PATH_INVALID');
  const selected=await selectedAnalyzer(engines,file);
  if(selected===-1)rows.push({path,errors:0,warnings:0,unsupported:true});
  else supported[selected].push(file);
 }
 for(let i=0;i<engines.length;i++)if(supported[i].length){
  const results=await engines[i].lintFiles(supported[i]);
  for(const result of results)rows.push({path:relative(root,result.filePath).split(sep).join('/'),errors:result.errorCount,warnings:result.warningCount});
 }
 return rows;
}
export function createLocalReadOnlyAdapters(options:LocalAdapterOptions):ObservationAdapters {
 const runner=options.gitRunner??defaultGit;
 const collectorRoot=realpathSync(options.collectorRoot),configPath=realpathSync(options.configPath);
 const lockPath=join(collectorRoot,'package-lock.json');
 const hasProfile=options.browserProfileSourceSha256!==undefined||options.browserProfileSha256!==undefined;
 if(hasProfile&&(!sha256(options.browserProfileSourceSha256)||!sha256(options.browserProfileSha256)))throw new Error('ANALYZER_CONFIG_MISMATCH');
 const pins:BrowserProfilePins|null=hasProfile?{sourceSha256:options.browserProfileSourceSha256!,profileSha256:options.browserProfileSha256!}:null;
 const call=(root:string,args:string[],input?:Buffer)=>{
  const result=runner(root,args,input);
  if(!result||!Buffer.isBuffer(result.stdout)||result.stdout.length>64*1024*1024)throw new Error('GIT_FAILED');
  return result;
 };
 const git=(root:string,args:string[],input?:Buffer)=>{const result=call(root,args,input);if(result.status!==0)throw new Error('GIT_FAILED');return result.stdout;};
 const rootFor=(value:string)=>{
  const root=realpathSync(value),gitRoot=realpathSync(git(root,['rev-parse','--show-toplevel']).toString('utf8').trim());
  if(root!==gitRoot||inside(root,collectorRoot)||inside(collectorRoot,root))throw new Error('GIT_ROOT_INVALID');
  return root;
 };
 const verifyToolchain=async()=>{
  if(digest(regularFile(configPath,1024*1024))!==options.configSha256||digest(regularFile(lockPath,8*1024*1024))!==options.lockfileSha256)throw new Error('ANALYZER_CONFIG_MISMATCH');
  if(pins)await loadBrowserProfile(collectorRoot,pins);
 };
 const startWorker=async(value:string,paths:string[],kind:'smartkpi-lint-worker-v1'|'smartkpi-lint-inventory-worker-v1')=>{
  const root=realpathSync(value);
  if(inside(root,collectorRoot)||inside(collectorRoot,root)||inside(root,configPath)||!uniquePaths(paths,true))throw new Error('ANALYZER_ROOT_INVALID');
  await verifyToolchain();
  const allowed=new Set(['PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','SYSTEMDRIVE']);
  const env:NodeJS.ProcessEnv={NODE_ENV:'test',...Object.fromEntries(Object.entries(process.env).filter(([key])=>allowed.has(key.toUpperCase())))};
  if(Buffer.byteLength(JSON.stringify({root,paths,configPath,collectorRoot,pins}),'utf8')>256*1024)throw new Error('ANALYZER_RESULT_INVALID');
  const worker=new Worker(new URL(import.meta.url),{workerData:{kind,root,paths,configPath,collectorRoot,pins},env,stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:768}});
  worker.stdout?.resume();worker.stderr?.resume();return worker;
 };
 return {
  snapshot:async(value,expectedSha)=>{
   if(!sha40(expectedSha))throw new Error('GIT_SHA_INVALID');
   const root=rootFor(value),head=git(root,['rev-parse','--verify','HEAD']).toString('utf8').trim();
   if(head!==expectedSha)throw new Error('GIT_HEAD_MISMATCH');
   const treeSha=git(root,['rev-parse',expectedSha+'^{tree}']).toString('utf8').trim();if(!sha40(treeSha))throw new Error('GIT_TREE_INVALID');
   const indexPath=resolve(root,git(root,['rev-parse','--git-path','index']).toString('utf8').trim());
   const indexBefore=regularFile(indexPath,32*1024*1024);
   const tree=parseGitTree(git(root,['ls-tree','--full-tree','-r','-z',expectedSha]));
   const index=git(root,['ls-files','--stage','-z']),flags=git(root,['ls-files','-v','-z']);
   if(!gitIndexMatchesTree(tree,index,flags))throw new Error('GIT_INDEX_INVALID');
   const objects=parseGitBlobs(tree,git(root,['cat-file','--batch'],Buffer.from(tree.map(e=>e.oid).join('\n')+'\n')));
   const entries=tree.map(e=>{
    const actual=trackedFile(root,e.path),object=objects.get(e.path);
    if(!object||!actual.equals(object))throw new Error('GIT_WORKTREE_MISMATCH');
    return {...e,sha256:digest(actual)};
   });
   const headAfter=git(root,['rev-parse','--verify','HEAD']).toString('utf8').trim();
   const indexAfter=regularFile(indexPath,32*1024*1024),indexRowsAfter=git(root,['ls-files','--stage','-z']),flagsAfter=git(root,['ls-files','-v','-z']);
   if(headAfter!==head||!indexBefore.equals(indexAfter)||!index.equals(indexRowsAfter)||!flags.equals(flagsAfter))throw new Error('GIT_STATE_CHANGED');
   return {commitSha:head,treeSha,indexSha256:digest(indexBefore),entries};
  },
  isAncestor:async(value,baselineSha,candidateSha)=>{
   if(!sha40(baselineSha)||!sha40(candidateSha))throw new Error('GIT_SHA_INVALID');
   const result=call(rootFor(value),['merge-base','--is-ancestor',baselineSha,candidateSha]);
   if(result.status===0)return true;if(result.status===1)return false;throw new Error('GIT_FAILED');
  },
  discover:async(value,paths)=>{
   const result=await awaitInventoryWorker(await startWorker(value,paths,'smartkpi-lint-inventory-worker-v1'),120000);
   await verifyToolchain();return result;
  },
  lint:async(value,paths)=>{
   const result=await awaitAnalyzerWorker(await startWorker(value,paths,'smartkpi-lint-worker-v1'),120000);
   await verifyToolchain();return result;
  },
  profileIdentity:async()=>{if(!pins)return null;await verifyToolchain();return {...pins};},
  hostIdentity:async()=>({hostVerified:false,repositoryVerified:false}),
 };
}

export function parseLintPolicy(input:unknown):LintPolicy {
 const bad=()=>{throw new Error('LINT_POLICY_INVALID');};
 if(!record(input))return bad();
 const common=['schema','repository','candidateSha','baselineSha','criticalPaths','lintPaths','nonCodeDispositions','configSha256','lockfileSha256','toolchainSha256'];
 const v2=input.schema==='smartkpi.lint-observation-policy.v2';
 if((input.schema!=='smartkpi.lint-observation-policy.v1'&&!v2)||!exact(input,v2?[...common,'browserProfileSourceSha256','browserProfileSha256']:common)
  ||(v2&&(!sha256(input.browserProfileSourceSha256)||!sha256(input.browserProfileSha256))))return bad();
 if(!sha40(input.candidateSha)||!sha40(input.baselineSha)
  ||!sha256(input.configSha256)||!sha256(input.lockfileSha256)||!sha256(input.toolchainSha256)
  ||!uniquePaths(input.criticalPaths)||!uniquePaths(input.lintPaths))return bad();
 if(!record(input.repository)||!exact(input.repository,['name','id'])||!text(input.repository.name)
  ||! /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.repository.name)
  ||typeof input.repository.id!=='number'||!Number.isSafeInteger(input.repository.id)||input.repository.id<1)return bad();
 const lintPaths=input.lintPaths;
 if(!Array.isArray(input.nonCodeDispositions)||input.nonCodeDispositions.length>10000)return bad();
 const dispositions:Array<{path:string;reason:string;evidenceReference:string}>=[];
 for(const item of input.nonCodeDispositions){
  if(!record(item)||!exact(item,['path','reason','evidenceReference'])||!safePath(item.path)||!nonCode(item.path)||!text(item.reason)||!text(item.evidenceReference))return bad();
  dispositions.push({path:item.path,reason:item.reason,evidenceReference:item.evidenceReference});
 }
 const keys=dispositions.map(d=>d.path.toLowerCase());
 if(new Set(keys).size!==keys.length||keys.some(key=>lintPaths.some(path=>path.toLowerCase()===key)))return bad();
 const commonPolicy={schema:'smartkpi.lint-observation-policy.v1' as const,repository:{name:input.repository.name,id:input.repository.id},
  candidateSha:input.candidateSha,baselineSha:input.baselineSha,criticalPaths:[...input.criticalPaths],lintPaths:[...input.lintPaths],
  nonCodeDispositions:dispositions,configSha256:input.configSha256,lockfileSha256:input.lockfileSha256,toolchainSha256:input.toolchainSha256};
 if(v2&&sha256(input.browserProfileSourceSha256)&&sha256(input.browserProfileSha256))
  return {...commonPolicy,schema:'smartkpi.lint-observation-policy.v2',browserProfileSourceSha256:input.browserProfileSourceSha256,browserProfileSha256:input.browserProfileSha256};
 return commonPolicy;
}

function snapshot(value:unknown):GitSnapshot|null {
 if(!record(value)||!sha40(value.commitSha)||!sha40(value.treeSha)||!sha256(value.indexSha256)||!Array.isArray(value.entries)||!value.entries.length||value.entries.length>10000)return null;
 const entries:GitEntry[]=[];
 for(const e of value.entries){
  if(!record(e)||!safePath(e.path)||(e.mode!=='100644'&&e.mode!=='100755')||!sha40(e.oid)||!sha256(e.sha256))return null;
  entries.push({path:e.path,mode:e.mode,oid:e.oid,sha256:e.sha256});
 }
 if(new Set(entries.map(e=>e.path.toLowerCase())).size!==entries.length)return null;
 entries.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 return {commitSha:value.commitSha,treeSha:value.treeSha,indexSha256:value.indexSha256,entries};
}
function analyzerRows(value:unknown,expected:string[]):LintRow[]|null {
 if(!Array.isArray(value)||value.length!==expected.length)return null;
 const allowed=new Set(expected),seen=new Set<string>(),rows:LintRow[]=[];
 for(const r of value){
  if(!record(r)||!safePath(r.path)||!allowed.has(r.path)||seen.has(r.path)||!count(r.errors)||!count(r.warnings)
   ||(r.unsupported!==undefined&&typeof r.unsupported!=='boolean')||(r.unsupported===true&&(r.errors!==0||r.warnings!==0)))return null;
  seen.add(r.path);rows.push({path:r.path,errors:r.errors,warnings:r.warnings,...(r.unsupported===true?{unsupported:true}:{})});
 }
 return rows;
}
function discoveredPaths(value:unknown,treePaths:string[]):string[]|null {
 if(!uniquePaths(value,true))return null;
 const allowed=new Set(treePaths);
 return value.every(path=>allowed.has(path))?value:null;
}
const sum=(rows:LintRow[],field:'errors'|'warnings')=>rows.reduce((total,row)=>total+row[field],0);

export async function observeReleaseLint(policy:LintPolicy,roots:{baseline:string;candidate:string},adapters:ObservationAdapters):Promise<LintObservation> {
 try{policy=parseLintPolicy(policy);}catch{
  return {schema:'smartkpi.lint-observation.v1',status:'UNVERIFIED',candidateSha:'',baselineSha:'',lint:null,evidence:null,
   policySha256:null,claimedToolchainSha256:null,provenance:null,inventory:null,diagnostics:emptyDiagnostics(),changedPaths:[],missingCoverage:[],reasons:['LINT_POLICY_INVALID']};
 }
 const result:LintObservation={schema:'smartkpi.lint-observation.v1',status:'UNVERIFIED',candidateSha:policy.candidateSha,baselineSha:policy.baselineSha,
  lint:null,evidence:null,policySha256:digest(Buffer.from(JSON.stringify(policy),'utf8')),claimedToolchainSha256:policy.toolchainSha256,
  provenance:null,inventory:null,diagnostics:emptyDiagnostics(),changedPaths:[],missingCoverage:[],reasons:[]};
 const stop=(code:string)=>{result.reasons.push(code);return result;};
 try{
  if(policy.schema==='smartkpi.lint-observation-policy.v2'){
   const identity=await adapters.profileIdentity?.();
   if(!identity||identity.sourceSha256!==policy.browserProfileSourceSha256||identity.profileSha256!==policy.browserProfileSha256)return stop('ANALYZER_CONFIG_MISMATCH');
  }
  const beforeBase=snapshot(await adapters.snapshot(roots.baseline,policy.baselineSha));
  const beforeCandidate=snapshot(await adapters.snapshot(roots.candidate,policy.candidateSha));
  if(!beforeBase||!beforeCandidate)return stop('GIT_SNAPSHOT_INVALID');
  if(beforeBase.commitSha!==policy.baselineSha)return stop('BASELINE_SHA_MISMATCH');
  if(beforeCandidate.commitSha!==policy.candidateSha)return stop('CANDIDATE_SHA_MISMATCH');
  if(!await adapters.isAncestor(roots.candidate,policy.baselineSha,policy.candidateSha))return stop('BASELINE_NOT_ANCESTOR');
  const baseMap=new Map(beforeBase.entries.map(e=>[e.path,e])),candidateMap=new Map(beforeCandidate.entries.map(e=>[e.path,e]));
  for(const m of [baseMap,candidateMap])if(m.get('eslint.config.mjs')?.sha256!==policy.configSha256||m.get('package-lock.json')?.sha256!==policy.lockfileSha256)return stop('TOOL_CONFIG_MISMATCH');
  const allPaths=[...new Set([...baseMap.keys(),...candidateMap.keys()])].sort();
  for(const path of allPaths){
   const a=baseMap.get(path),b=candidateMap.get(path);
   if(!a)result.changedPaths.push({path,kind:'added'});
   else if(!b)result.changedPaths.push({path,kind:'deleted'});
   else if(a.mode!==b.mode||a.oid!==b.oid||a.sha256!==b.sha256)result.changedPaths.push({path,kind:'modified'});
  }
  if(policy.criticalPaths.some(path=>!candidateMap.has(path)))return stop('CRITICAL_PATH_MISSING');
  if(policy.lintPaths.some(path=>!baseMap.has(path)&&!candidateMap.has(path)))return stop('ANALYZER_PATH_MISSING');
  const baseTreePaths=beforeBase.entries.map(entry=>entry.path),candidateTreePaths=beforeCandidate.entries.map(entry=>entry.path);
  const baseDiscovered=discoveredPaths(await adapters.discover(roots.baseline,baseTreePaths),baseTreePaths);
  const candidateDiscovered=discoveredPaths(await adapters.discover(roots.candidate,candidateTreePaths),candidateTreePaths);
  if(!baseDiscovered||!candidateDiscovered)return stop('ANALYZER_INVENTORY_INVALID');
  const expectedPaths=[...new Set([...baseDiscovered,...candidateDiscovered])];
  if(!uniquePaths(expectedPaths,true))return stop('ANALYZER_INVENTORY_INVALID');
  const expected=new Set(expectedPaths),declared=new Set(policy.lintPaths);
  const missing=expectedPaths.filter(path=>!declared.has(path)),extra=policy.lintPaths.filter(path=>!expected.has(path));
  if(missing.length||extra.length){result.missingCoverage=[...new Set([...missing,...extra])].sort();return stop('ANALYZER_INVENTORY_MISMATCH');}
  const approved=new Set(policy.lintPaths),dispositions=new Set(policy.nonCodeDispositions.map(d=>d.path));
  const required=new Set([...result.changedPaths.map(c=>c.path),...policy.criticalPaths]);
  result.missingCoverage=[...required].filter(path=>!candidateMap.has(path)||(!approved.has(path)&&!dispositions.has(path))).sort();
  const basePaths=policy.lintPaths.filter(path=>baseMap.has(path));
  const candidatePaths=policy.lintPaths.filter(path=>candidateMap.has(path));
  const baseRows=analyzerRows(await adapters.lint(roots.baseline,basePaths),basePaths);
  const candidateRows=analyzerRows(await adapters.lint(roots.candidate,candidatePaths),candidatePaths);
  if(!baseRows||!candidateRows)return stop('ANALYZER_RESULT_INVALID');
  const baseUnsupported=baseRows.filter(row=>row.unsupported).map(row=>row.path);
  const candidateUnsupported=candidateRows.filter(row=>row.unsupported).map(row=>row.path);
  result.missingCoverage=[...new Set([...result.missingCoverage,...baseUnsupported,...candidateUnsupported])].sort();
  const afterBase=snapshot(await adapters.snapshot(roots.baseline,policy.baselineSha));
  const afterCandidate=snapshot(await adapters.snapshot(roots.candidate,policy.candidateSha));
  if(!afterBase||!afterCandidate||JSON.stringify(afterBase)!==JSON.stringify(beforeBase)||JSON.stringify(afterCandidate)!==JSON.stringify(beforeCandidate))return stop('GIT_STATE_CHANGED');
  result.provenance={baselineTreeSha:beforeBase.treeSha,candidateTreeSha:beforeCandidate.treeSha,baselineSourceSha256:sourceDigest(beforeBase.entries),
   candidateSourceSha256:sourceDigest(beforeCandidate.entries),baselineFiles:beforeBase.entries.length,candidateFiles:beforeCandidate.entries.length};
  result.inventory={baselinePaths:[...basePaths].sort(),candidatePaths:[...candidatePaths].sort(),criticalPaths:[...policy.criticalPaths].sort()};
  const changed=new Set(result.changedPaths.map(c=>c.path)),critical=new Set(policy.criticalPaths);
  const changedMissing=result.missingCoverage.some(path=>changed.has(path)),criticalMissing=result.missingCoverage.some(path=>critical.has(path));
  const candidateIncomplete=result.missingCoverage.some(path=>candidateMap.has(path)),baseIncomplete=result.missingCoverage.some(path=>baseMap.has(path));
  result.diagnostics={errors:candidateIncomplete?null:sum(candidateRows,'errors'),warnings:candidateIncomplete?null:sum(candidateRows,'warnings'),baselineWarnings:baseIncomplete?null:sum(baseRows,'warnings'),
   changedWarnings:changedMissing?null:sum(candidateRows.filter(r=>changed.has(r.path)),'warnings'),
   releaseCriticalWarnings:criticalMissing?null:sum(candidateRows.filter(r=>critical.has(r.path)),'warnings')};
  if(result.missingCoverage.length)result.reasons.push('ANALYZER_COVERAGE_MISSING');
  const d=result.diagnostics;
  if(d.errors!==null&&d.warnings!==null&&d.baselineWarnings!==null&&d.changedWarnings!==null&&d.releaseCriticalWarnings!==null){
   result.lint={errors:d.errors,warnings:d.warnings,baselineWarnings:d.baselineWarnings,changedWarnings:d.changedWarnings,releaseCriticalWarnings:d.releaseCriticalWarnings};
   if(d.errors>0)result.reasons.push('LINT_ERRORS');
   if(d.changedWarnings>0)result.reasons.push('CHANGED_FILE_WARNINGS');
   if(d.releaseCriticalWarnings>0)result.reasons.push('RELEASE_CRITICAL_WARNINGS');
   if(d.warnings>d.baselineWarnings)result.reasons.push('REPOSITORY_WARNING_REGRESSION');
  }
  const host=await adapters.hostIdentity();
  if(!host||host.hostVerified!==true||host.repositoryVerified!==true)result.reasons.push('HOST_IDENTITY_UNVERIFIED');
  result.status=result.reasons.includes('HOST_IDENTITY_UNVERIFIED')||result.missingCoverage.length?'UNVERIFIED':result.reasons.length?'FAIL':'OBSERVED';
  return result;
 }catch(error){
  const allowed=['ANALYZER_TIMEOUT','ANALYZER_FAILED','ANALYZER_RESULT_INVALID','ANALYZER_CONFIG_MISMATCH'];
  return stop(error instanceof Error&&allowed.includes(error.message)?error.message:'OBSERVATION_FAILED');
 }
}

if(!isMainThread&&record(workerData)&&(workerData.kind==='smartkpi-lint-worker-v1'||workerData.kind==='smartkpi-lint-inventory-worker-v1')&&parentPort){
 const port=parentPort;
 const run=async()=>{
  if(typeof workerData.root!=='string'||!isAbsolute(workerData.root)||typeof workerData.configPath!=='string'||!isAbsolute(workerData.configPath)||!uniquePaths(workerData.paths,true))throw new Error('invalid');
  let pins:BrowserProfilePins|null=null,browserConfig:Linter.Config[]|undefined;
  if(workerData.pins!==null&&workerData.pins!==undefined){
   if(!record(workerData.pins)||!exact(workerData.pins,['sourceSha256','profileSha256'])||!sha256(workerData.pins.sourceSha256)||!sha256(workerData.pins.profileSha256)
    ||typeof workerData.collectorRoot!=='string'||!isAbsolute(workerData.collectorRoot))throw new Error('invalid');
   pins={sourceSha256:workerData.pins.sourceSha256,profileSha256:workerData.pins.profileSha256};
   browserConfig=(await loadBrowserProfile(workerData.collectorRoot,pins)).config;
  }
  const result=workerData.kind==='smartkpi-lint-worker-v1'
   ?{rows:await lintInWorker(workerData.root,workerData.paths,workerData.configPath,browserConfig)}
   :{paths:await discoverInWorker(workerData.root,workerData.paths,workerData.configPath,browserConfig)};
  if(pins)await loadBrowserProfile(workerData.collectorRoot,pins);
  return result;
 };
 void run().then(result=>port.postMessage({ok:true,...result}),()=>port.postMessage({ok:false}));
}
