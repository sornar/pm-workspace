import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync,unlinkSync,rmdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,sep,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {pathToFileURL} from 'node:url';
import {parseLintPolicy,observeReleaseLint,parseGitTree,gitIndexMatchesTree,parseGitBlobs,createLocalReadOnlyAdapters,awaitAnalyzerWorker,type LintRow} from '../server/release-lint-observation.ts';
import * as lintObserver from '../server/release-lint-observation.ts';

const BASE='b'.repeat(40),CANDIDATE='c'.repeat(40),CONFIG='1'.repeat(64),LOCK='2'.repeat(64),TOOLCHAIN='3'.repeat(64);
const entry=(path:string,oid:string,sha256='4'.repeat(64))=>({path,mode:'100644' as const,oid:oid.repeat(40),sha256});
const baseline={commitSha:BASE,treeSha:'d'.repeat(40),indexSha256:'5'.repeat(64),entries:[
 entry('eslint.config.mjs','1',CONFIG),entry('package-lock.json','2',LOCK),entry('src/a.ts','3'),entry('src/critical.ts','4'),entry('docs/note.md','5'),
]};
const candidate={commitSha:CANDIDATE,treeSha:'e'.repeat(40),indexSha256:'6'.repeat(64),entries:[
 entry('eslint.config.mjs','1',CONFIG),entry('package-lock.json','2',LOCK),entry('src/a.ts','7'),entry('src/critical.ts','4'),entry('docs/note.md','8'),
]};
const policy=()=>({schema:'smartkpi.lint-observation-policy.v1' as const,repository:{name:'fixture/repo',id:7},candidateSha:CANDIDATE,baselineSha:BASE,
 criticalPaths:['src/critical.ts'],lintPaths:['src/a.ts','src/critical.ts'],
 nonCodeDispositions:[{path:'docs/note.md',reason:'Documentation',evidenceReference:'fixture:review'}],
 configSha256:CONFIG,lockfileSha256:LOCK,toolchainSha256:TOOLCHAIN});
const rows=(warnings=0)=>[{path:'src/a.ts',errors:0,warnings},{path:'src/critical.ts',errors:0,warnings:0}];
function fixture(){
 const before=structuredClone(baseline),after=structuredClone(candidate);
 let host={hostVerified:true,repositoryVerified:true},ancestor=true;
 let baseRows:LintRow[]=rows(1),candidateRows:LintRow[]=rows(),candidateReads=0;
 const adapters={
  snapshot:async(root:string)=>structuredClone(root==='base'?before:after),
  isAncestor:async()=>ancestor,
  discover:async(_root:string,paths:string[])=>paths.filter(path=>['src/a.ts','src/critical.ts'].includes(path)),
  lint:async(root:string)=>structuredClone(root==='base'?baseRows:candidateRows),
  hostIdentity:async()=>host,
 };
 return {adapters,before,after,setHost:(v:typeof host)=>{host=v;},setAncestor:(v:boolean)=>{ancestor=v;},
  setBaseRows:(v:typeof baseRows)=>{baseRows=v;},setCandidateRows:(v:typeof candidateRows)=>{candidateRows=v;},
  moveCandidate:()=>{adapters.snapshot=async(root:string)=>{if(root==='base')return structuredClone(before);candidateReads++;return {...structuredClone(after),indexSha256:(candidateReads===1?'6':'9').repeat(64)};};}};
}
const run=async(f=fixture(),p=policy())=>observeReleaseLint(parseLintPolicy(p),{baseline:'base',candidate:'candidate'},f.adapters);

test('complete synthetic observation counts baseline, changed and critical warnings without a trust claim',async()=>{
 const result=await run();
 assert.equal(result.status,'OBSERVED');
 assert.deepEqual(result.lint,{errors:0,warnings:0,baselineWarnings:1,changedWarnings:0,releaseCriticalWarnings:0});
 assert.equal(result.provenance?.baselineTreeSha,'d'.repeat(40));assert.equal(result.provenance?.candidateTreeSha,'e'.repeat(40));
 assert.equal(result.provenance?.baselineFiles,5);assert.equal(result.provenance?.candidateFiles,5);
 assert.match(result.provenance?.candidateSourceSha256??'',/^[a-f0-9]{64}$/);
 assert.deepEqual(result.inventory?.baselinePaths,['src/a.ts','src/critical.ts']);assert.deepEqual(result.inventory?.candidatePaths,['src/a.ts','src/critical.ts']);
 assert.deepEqual(result.inventory?.criticalPaths,['src/critical.ts']);assert.match(result.policySha256??'',/^[a-f0-9]{64}$/);
 assert.equal(result.claimedToolchainSha256,TOOLCHAIN);
 assert.equal(result.evidence,null);assert.equal('trusted' in result,false);assert.equal('verified' in result,false);
});

test('inventory omitted unchanged configured files leave errors and warnings unknown',async()=>{
 for(const diagnostic of ['error','warning'] as const){
  const f=fixture(),legacy=entry('src/legacy.ts','9');f.before.entries.push(legacy);f.after.entries.push(structuredClone(legacy));
  const adapters={...f.adapters,
   discover:async(_root:string,paths:string[])=>paths.filter(path=>['src/a.ts','src/critical.ts','src/legacy.ts'].includes(path)),
   lint:async(_root:string,paths:string[])=>paths.map(path=>({path,errors:path==='src/legacy.ts'&&diagnostic==='error'?1:0,warnings:path==='src/legacy.ts'&&diagnostic==='warning'?1:0})),
  };
  const r=await observeReleaseLint(policy(),{baseline:'base',candidate:'candidate'},adapters);
  assert.equal(r.status,'UNVERIFIED');assert.equal(r.lint,null);assert.equal(r.evidence,null);
  assert.deepEqual(r.diagnostics,{errors:null,warnings:null,baselineWarnings:null,changedWarnings:null,releaseCriticalWarnings:null});
  assert.ok(r.reasons.includes('ANALYZER_INVENTORY_MISMATCH'));assert.ok(r.missingCoverage.includes('src/legacy.ts'));
 }
});

test('inventory claiming an unconfigured file fails before reporting totals',async()=>{
 const f=fixture(),ignored=entry('src/ignored.ts','9');f.before.entries.push(ignored);f.after.entries.push(structuredClone(ignored));
 const p=policy();p.lintPaths.push('src/ignored.ts');
 const adapters={...f.adapters,
  discover:async(_root:string,paths:string[])=>paths.filter(path=>['src/a.ts','src/critical.ts'].includes(path)),
  lint:async(_root:string,paths:string[])=>paths.map(path=>({path,errors:0,warnings:0})),
 };
 const r=await observeReleaseLint(p,{baseline:'base',candidate:'candidate'},adapters);
 assert.equal(r.status,'UNVERIFIED');assert.equal(r.lint,null);assert.ok(r.reasons.includes('ANALYZER_INVENTORY_MISMATCH'));
});

test('inventory discovery rejects duplicates, invalid paths and paths outside the tree',async()=>{
 const invalid:unknown[]=[['src/a.ts','src/a.ts'],['src/a.ts','../outside.ts'],['src/a.ts','src/not-in-tree.ts'],['src/a.ts',7]];
 for(const value of invalid){
  const f=fixture(),adapters={...f.adapters,discover:async()=>value as string[]};
  const r=await observeReleaseLint(policy(),{baseline:'base',candidate:'candidate'},adapters);
  assert.equal(r.status,'UNVERIFIED');assert.equal(r.lint,null);assert.ok(r.reasons.includes('ANALYZER_INVENTORY_INVALID'));
 }
});

test('inventory uses both complete Git trees and retains deleted-path coverage failure',async()=>{
 const f=fixture();f.before.entries.push(entry('src/base-only.ts','a'));f.after.entries.push(entry('src/new-only.ts','b'));
 const p=policy();p.lintPaths.push('src/base-only.ts','src/new-only.ts');const visits:Array<{root:string;paths:string[]}>=[];
 const adapters={...f.adapters,
  discover:async(root:string,paths:string[])=>{visits.push({root,paths:[...paths]});return paths.filter(path=>path.startsWith('src/'));},
  lint:async(_root:string,paths:string[])=>paths.map(path=>({path,errors:0,warnings:0})),
 };
 const r=await observeReleaseLint(p,{baseline:'base',candidate:'candidate'},adapters);
 assert.equal(visits.length,2);assert.equal(visits[0].root,'base');assert.equal(visits[1].root,'candidate');
 assert.ok(visits[0].paths.includes('src/base-only.ts'));assert.ok(!visits[0].paths.includes('src/new-only.ts'));
 assert.ok(visits[1].paths.includes('src/new-only.ts'));assert.ok(!visits[1].paths.includes('src/base-only.ts'));
 assert.equal(r.status,'UNVERIFIED');assert.equal(r.lint,null);assert.ok(r.missingCoverage.includes('src/base-only.ts'));
 assert.ok(!r.reasons.includes('ANALYZER_INVENTORY_MISMATCH'));
});

test('inventory discovery timeout leaves the observation unverified',async()=>{
 const f=fixture(),adapters={...f.adapters,discover:async()=>{throw new Error('ANALYZER_TIMEOUT');}};
 const r=await observeReleaseLint(policy(),{baseline:'base',candidate:'candidate'},adapters);
 assert.equal(r.status,'UNVERIFIED');assert.equal(r.lint,null);assert.equal(r.evidence,null);assert.ok(r.reasons.includes('ANALYZER_TIMEOUT'));
});

test('a missing protected host or repository identity remains unverified even with complete diagnostic counts',async()=>{
 const f=fixture();f.setHost({hostVerified:false,repositoryVerified:false});const result=await run(f);
 assert.equal(result.status,'UNVERIFIED');assert.equal(result.evidence,null);assert.ok(result.reasons.includes('HOST_IDENTITY_UNVERIFIED'));
 assert.deepEqual(result.lint,{errors:0,warnings:0,baselineWarnings:1,changedWarnings:0,releaseCriticalWarnings:0});
});

test('warning growth, changed warnings, critical warnings and errors independently fail',async()=>{
 for(const [baseRows,candidateRows,reason] of [
  [rows(0),rows(1),'REPOSITORY_WARNING_REGRESSION'],
  [rows(1),rows(1),'CHANGED_FILE_WARNINGS'],
  [rows(1),[{path:'src/a.ts',errors:0,warnings:0},{path:'src/critical.ts',errors:0,warnings:1}],'RELEASE_CRITICAL_WARNINGS'],
  [rows(1),[{path:'src/a.ts',errors:1,warnings:0},{path:'src/critical.ts',errors:0,warnings:0}],'LINT_ERRORS'],
 ] as const){const f=fixture();f.setBaseRows([...baseRows]);f.setCandidateRows([...candidateRows]);const r=await run(f);assert.equal(r.status,'FAIL');assert.ok(r.reasons.includes(reason),reason);}
});

test('changed executable source outside analyzer coverage is unverified instead of zero warnings',async()=>{
 const f=fixture();f.after.entries.push(entry('integrations/smartkpi/script.js','9'));const r=await run(f);
 assert.equal(r.status,'UNVERIFIED');assert.equal(r.lint,null);assert.deepEqual(r.missingCoverage,['integrations/smartkpi/script.js']);
 assert.equal(r.diagnostics.errors,null);assert.equal(r.diagnostics.warnings,null);
});

test('changed documentation requires an explicit per-path disposition',async()=>{
 const p=policy();p.nonCodeDispositions=[];const r=await run(fixture(),p);
 assert.equal(r.status,'UNVERIFIED');assert.equal(r.lint,null);assert.deepEqual(r.missingCoverage,['docs/note.md']);
});

test('missing, duplicate, extra and invalid analyzer rows fail closed',async()=>{
 const invalid=[
  [{path:'src/a.ts',errors:0,warnings:0}],
  [rows()[0],rows()[0]],
  [...rows(),{path:'src/other.ts',errors:0,warnings:0}],
  [{path:'src/a.ts',errors:0,warnings:-1},rows()[1]],
 ];
 for(const result of invalid){const f=fixture();f.setCandidateRows(result);const r=await run(f);assert.equal(r.status,'UNVERIFIED');assert.equal(r.lint,null);assert.ok(r.reasons.includes('ANALYZER_RESULT_INVALID'));}
});

test('an analyzer-ignored changed file cannot be counted as a zero-warning result',async()=>{
 const f=fixture();f.setCandidateRows([{path:'src/a.ts',errors:0,warnings:0,unsupported:true},rows()[1]]);
 const result=await run(f);assert.equal(result.status,'UNVERIFIED');assert.equal(result.lint,null);
 assert.ok(result.missingCoverage.includes('src/a.ts'));assert.equal(result.diagnostics.warnings,null);
});

test('missing or deleted critical files do not disappear from the gate',async()=>{
 const f=fixture();f.after.entries=f.after.entries.filter(e=>e.path!=='src/critical.ts');const r=await run(f);
 assert.equal(r.status,'UNVERIFIED');assert.equal(r.lint,null);assert.ok(r.reasons.includes('CRITICAL_PATH_MISSING'));
});

test('moving Git state, wrong SHA and non-ancestor baseline fail closed',async()=>{
 const moved=fixture();moved.moveCandidate();assert.ok((await run(moved)).reasons.includes('GIT_STATE_CHANGED'));
 const wrong=fixture();wrong.after.commitSha='f'.repeat(40);assert.ok((await run(wrong)).reasons.includes('CANDIDATE_SHA_MISMATCH'));
 const diverged=fixture();diverged.setAncestor(false);assert.ok((await run(diverged)).reasons.includes('BASELINE_NOT_ANCESTOR'));
});

test('policy rejects empty, duplicate, escaping and unsupported dispositions',()=>{
 const empty=policy();empty.criticalPaths=[];assert.throws(()=>parseLintPolicy(empty));
 const duplicate=policy();duplicate.criticalPaths=['src/critical.ts','SRC/CRITICAL.ts'];assert.throws(()=>parseLintPolicy(duplicate));
 const escape=policy();escape.lintPaths=['../outside.ts'];assert.throws(()=>parseLintPolicy(escape));
 const executable=policy();executable.nonCodeDispositions=[{path:'integrations/smartkpi/script.js',reason:'skip',evidenceReference:'fixture:review'}];assert.throws(()=>parseLintPolicy(executable));
});

test('v2 policy requires exact profile pins and a matching adapter identity',async()=>{
 const old=policy();assert.deepEqual(parseLintPolicy(old),old);
 const v2={...old,schema:'smartkpi.lint-observation-policy.v2' as const,browserProfileSourceSha256:'a'.repeat(64),browserProfileSha256:'b'.repeat(64)};
 assert.deepEqual(parseLintPolicy(v2),v2);
 for(const invalid of [
  {...v2,browserProfileSha256:'bad'},
  {...v2,browserProfileSourceSha256:'A'.repeat(64)},
  {...v2,unexpected:true},
  {...old,browserProfileSha256:'b'.repeat(64)},
 ])assert.throws(()=>parseLintPolicy(invalid));
 const missing={...v2} as Partial<typeof v2>;delete missing.browserProfileSha256;assert.throws(()=>parseLintPolicy(missing));
 const f=fixture(),noProfile=await observeReleaseLint(v2,{baseline:'base',candidate:'candidate'},f.adapters);
 assert.equal(noProfile.status,'UNVERIFIED');assert.equal(noProfile.lint,null);assert.ok(noProfile.reasons.includes('ANALYZER_CONFIG_MISMATCH'));
 const wrong={...f.adapters,profileIdentity:async()=>({sourceSha256:'c'.repeat(64),profileSha256:'b'.repeat(64)})};
 const mismatch=await observeReleaseLint(v2,{baseline:'base',candidate:'candidate'},wrong);
 assert.equal(mismatch.status,'UNVERIFIED');assert.equal(mismatch.lint,null);assert.ok(mismatch.reasons.includes('ANALYZER_CONFIG_MISMATCH'));
});

test('browser profile has stable canonical JSON and exact host-owned selectors',async()=>{
 const profile=await import('../server/release-lint-browser-profile.ts');
 assert.equal(profile.canonicalJson({b:1,a:[{z:3,y:2}]}),'{"a":[{"y":2,"z":3}],"b":1}');
 assert.equal(profile.canonicalJson({a:1,b:2}),profile.canonicalJson({b:2,a:1}));
 for(const bad of [undefined,NaN,Infinity,1n,new Date(),{x:undefined},[undefined]])assert.throws(()=>profile.canonicalJson(bad));
 const cycle:Record<string,unknown>={};cycle.self=cycle;assert.throws(()=>profile.canonicalJson(cycle));
 const sparse=new Array(1),hidden=[1],accessor:number[]=[];Object.defineProperty(hidden,'extra',{value:1});Object.defineProperty(accessor,'0',{get:()=>1,enumerable:true});
 for(const bad of [sparse,hidden,accessor])assert.throws(()=>profile.canonicalJson(bad));
 assert.deepEqual(profile.BROWSER_LINT_PATHS,[
  'integrations/smartkpi/permissions.js','integrations/smartkpi/pm-auth.js','integrations/smartkpi/pm-operations.js',
  'integrations/smartkpi/script.js','integrations/smartkpi/pm-bridge.js',
 ]);
 const definition=profile.createBrowserLintProfile(),fingerprint=profile.browserProfileSha256(definition);
 assert.match(fingerprint,/^[a-f0-9]{64}$/);assert.equal(profile.browserProfileSha256(profile.createBrowserLintProfile()),fingerprint);
 assert.notEqual(profile.browserProfileSha256({...definition,versions:{...definition.versions,node:definition.versions.node+'-changed'}}),fingerprint);
 const altered={...definition,config:definition.config.map((config,index)=>index===0?{...config,rules:{...config.rules,'no-undef':'off' as const}}:config)};
 assert.notEqual(profile.browserProfileSha256(altered),fingerprint);
 assert.ok(!profile.canonicalJson(definition).includes('"SmartKpiAdmin"'));
});

test('v2 adapter rejects a wrong host profile source pin before discovery',async()=>{
 const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-v2-pin-')));assert.ok(temp.startsWith(tempRoot+sep));
 const target=join(temp,'target'),src=join(target,'src'),file=join(src,'a.ts');mkdirSync(target);mkdirSync(src);writeFileSync(file,'export const a=1;');
 const collectorRoot=resolve('.'),configPath=resolve('eslint.config.mjs'),lockPath=resolve('package-lock.json');
 const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex');
 const profile=await import('../server/release-lint-browser-profile.ts'),sourceSha=hash(profile.browserProfileSourcePath()),profileSha=profile.browserProfileSha256(profile.createBrowserLintProfile());
 try{for(const pins of [{browserProfileSourceSha256:'0'.repeat(64),browserProfileSha256:profileSha},{browserProfileSourceSha256:sourceSha,browserProfileSha256:'1'.repeat(64)}]){
  const adapters=createLocalReadOnlyAdapters({collectorRoot,configPath,configSha256:hash(configPath),lockfileSha256:hash(lockPath),...pins});
  await assert.rejects(()=>adapters.discover(target,['src/a.ts']),error=>error instanceof Error&&error.message==='ANALYZER_CONFIG_MISMATCH');
 }}
 finally{unlinkSync(file);rmdirSync(src);rmdirSync(target);rmdirSync(temp);}
});

test('policy and Git paths reject control characters rather than accepting ambiguous inputs',()=>{
 const bad=policy();bad.nonCodeDispositions=[{path:'docs/note.md',reason:'bad\u0001reason',evidenceReference:'fixture:review'}];assert.throws(()=>parseLintPolicy(bad));
 const oid='a'.repeat(40);assert.throws(()=>parseGitTree(Buffer.from(`100644 blob ${oid}\tsrc/bad\u007f.ts\0`)));
});

test('the core rejects malformed policy even if a caller bypasses the parser',async()=>{
 const p=policy();p.criticalPaths=[];const r=await observeReleaseLint(p,{baseline:'base',candidate:'candidate'},fixture().adapters);
 assert.equal(r.status,'UNVERIFIED');assert.equal(r.evidence,null);assert.ok(r.reasons.includes('LINT_POLICY_INVALID'));
});

test('Git tree parser rejects symlinks, submodules, escaping paths and case collisions',()=>{
 const oid='a'.repeat(40),one=(mode:string,kind:string,path:string)=>`${mode} ${kind} ${oid}\t${path}\0`;
 assert.deepEqual(parseGitTree(Buffer.from(one('100644','blob','src/a.ts'))),[{mode:'100644',oid,path:'src/a.ts'}]);
 for(const raw of [one('120000','blob','src/link'),one('160000','commit','src/submodule'),one('100644','blob','../outside.ts'),one('100644','blob','C:/outside.ts'),one('100644','blob','.git/config'),one('100644','blob','src/CON.ts'),one('100644','blob','src/invalid?.ts'),one('100644','blob','src/a.ts')+one('100644','blob','src/A.ts')])
  assert.throws(()=>parseGitTree(Buffer.from(raw)));
 assert.throws(()=>parseGitTree(Buffer.from([0xff,0x00])));
 assert.throws(()=>parseGitTree(Buffer.from(one('100644','blob','src/a.ts').slice(0,-1))));
});

test('index must match the tree and every flag must be ordinary H',()=>{
 const oid='a'.repeat(40),tree=parseGitTree(Buffer.from(`100644 blob ${oid}\tsrc/a.ts\0`));
 const index=Buffer.from(`100644 ${oid} 0\tsrc/a.ts\0`),flags=(tag:string)=>Buffer.from(`${tag} src/a.ts\0`);
 assert.equal(gitIndexMatchesTree(tree,index,flags('H')),true);
 assert.equal(gitIndexMatchesTree(tree,index,flags('h')),false);
 assert.equal(gitIndexMatchesTree(tree,index,flags('S')),false);
 assert.equal(gitIndexMatchesTree(tree,Buffer.from(`100644 ${'b'.repeat(40)} 0\tsrc/a.ts\0`),flags('H')),false);
 assert.equal(gitIndexMatchesTree(tree,Buffer.from(`100644 ${oid} 1\tsrc/a.ts\0`),flags('H')),false);
 assert.equal(gitIndexMatchesTree(tree,index,Buffer.alloc(0)),false);
});

test('Git blob batch checks object identity, byte size and terminators',()=>{
 const oid='f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f',tree=parseGitTree(Buffer.from(`100644 blob ${oid}\tsrc/a.ts\0`));
 assert.equal(parseGitBlobs(tree,Buffer.from(`${oid} blob 3\nabc\n`)).get('src/a.ts')?.toString(),'abc');
 for(const raw of [`${oid} blob 4\nabc\n`,`${oid} blob 3\nabd\n`,`${oid} blob 3\nabc`,`${'a'.repeat(40)} blob 3\nabc\n`])
  assert.throws(()=>parseGitBlobs(tree,Buffer.from(raw)));
});

test('read-only Git adapter compares actual regular-file bytes and rejects special index flags',async()=>{
 const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-observation-')));
 assert.ok(temp.startsWith(tempRoot+sep));
 const root=join(temp,'repo'),src=join(root,'src'),file=join(src,'a.ts'),index=join(temp,'index');
 mkdirSync(root);mkdirSync(src);writeFileSync(file,'abc');writeFileSync(index,'synthetic index');
 let tag='H';const oid='f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f';
 const gitRunner=(_cwd:string,args:string[],input?:Buffer)=>{
  const key=args.join(' ');let out:string;
  switch(key){
   case 'rev-parse --show-toplevel':out=root+'\n';break;
   case 'rev-parse --verify HEAD':out=CANDIDATE+'\n';break;
   case `rev-parse ${CANDIDATE}^{tree}`:out='d'.repeat(40)+'\n';break;
   case 'rev-parse --git-path index':out=index+'\n';break;
   case `ls-tree --full-tree -r -z ${CANDIDATE}`:out=`100644 blob ${oid}\tsrc/a.ts\0`;break;
   case 'ls-files --stage -z':out=`100644 ${oid} 0\tsrc/a.ts\0`;break;
   case 'ls-files -v -z':out=`${tag} src/a.ts\0`;break;
   case 'cat-file --batch':assert.equal(input?.toString(),oid+'\n');out=`${oid} blob 3\nabc\n`;break;
   default:throw new Error('Unexpected Git command: '+key);
  }
  return {status:0,stdout:Buffer.from(out)};
 };
 try{
  const adapters=createLocalReadOnlyAdapters({collectorRoot:resolve('.'),configPath:resolve('eslint.config.mjs'),configSha256:CONFIG,lockfileSha256:LOCK,gitRunner});
  const observed=await adapters.snapshot(root,CANDIDATE);
  assert.equal(observed.entries[0].sha256,createHash('sha256').update('abc').digest('hex'));
  writeFileSync(file,'abd');await assert.rejects(()=>adapters.snapshot(root,CANDIDATE));
  writeFileSync(file,'abc');tag='S';await assert.rejects(()=>adapters.snapshot(root,CANDIDATE));
 }finally{unlinkSync(file);rmdirSync(src);rmdirSync(root);unlinkSync(index);rmdirSync(temp);}
});

test('unrelated worker import does not send an unsolicited collector message',async()=>{
 const moduleUrl=new URL('../server/release-lint-observation.ts',import.meta.url).href;
 const script=`const {parentPort}=require('node:worker_threads'); import(${JSON.stringify(moduleUrl)}).then(()=>parentPort.postMessage({kind:'user'})).catch(()=>parentPort.postMessage({kind:'import-failed'}));`;
 const worker=new Worker(script,{eval:true,workerData:{kind:'unrelated-worker'}});let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const message=await new Promise<unknown>((resolve,reject)=>{
   timer=setTimeout(()=>reject(new Error('WORKER_TEST_TIMEOUT')),20000);
   worker.once('message',resolve);worker.once('error',reject);
  });
  assert.deepEqual(message,{kind:'user'});
 }finally{if(timer)clearTimeout(timer);await worker.terminate();}
});

test('discovery worker uses host config and ignores target config and untracked files',async()=>{
 const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-discovery-')));assert.ok(temp.startsWith(tempRoot+sep));
 const target=join(temp,'target'),src=join(target,'src'),integrations=join(target,'integrations'),smartkpi=join(integrations,'smartkpi'),docs=join(target,'docs');
 mkdirSync(target);mkdirSync(src);mkdirSync(integrations);mkdirSync(smartkpi);mkdirSync(docs);
 const configured=join(src,'a.ts'),untracked=join(src,'untracked.ts'),ignored=join(smartkpi,'ignored.js'),note=join(docs,'note.md'),targetConfig=join(target,'eslint.config.mjs');
 writeFileSync(configured,'export const a=1;');writeFileSync(untracked,'export const b=2;');writeFileSync(ignored,'const ignored=1;');writeFileSync(note,'# Note');writeFileSync(targetConfig,"throw new Error('TARGET_CONFIG_EXECUTED');");
 try{
  const collectorRoot=resolve('.'),configPath=resolve('eslint.config.mjs'),lockPath=resolve('package-lock.json');
  const hash=(file:string)=>createHash('sha256').update(readFileSync(file)).digest('hex');
  const adapters=createLocalReadOnlyAdapters({collectorRoot,configPath,configSha256:hash(configPath),lockfileSha256:hash(lockPath)});
  let discovered:string[]=[];
  await assert.doesNotReject(async()=>{discovered=await adapters.discover(target,['src/a.ts','integrations/smartkpi/ignored.js','docs/note.md','eslint.config.mjs']);});
  assert.deepEqual(discovered,['src/a.ts']);assert.ok(!discovered.includes('src/untracked.ts'));
 }finally{unlinkSync(targetConfig);unlinkSync(note);unlinkSync(ignored);unlinkSync(untracked);unlinkSync(configured);rmdirSync(docs);rmdirSync(smartkpi);rmdirSync(integrations);rmdirSync(src);rmdirSync(target);rmdirSync(temp);}
});

function inlineDirectiveFixture(sources:Record<string,string>){
 const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-inline-')));
 assert.ok(temp.startsWith(tempRoot+sep));
 const collector=join(temp,'collector'),target=join(temp,'target'),src=join(target,'src');
 mkdirSync(collector);mkdirSync(target);mkdirSync(src);
 const config=join(collector,'eslint.config.mjs'),lock=join(collector,'package-lock.json'),targetConfig=join(target,'eslint.config.mjs');
 const configText="export default [{files:['**/*.js'],languageOptions:{globals:{HOST_ALLOWED:'readonly'}},linterOptions:{noInlineConfig:false},rules:{'no-undef':'error','no-unused-vars':'warn'}}];\n";
 const lockText='{}';writeFileSync(config,configText);writeFileSync(lock,lockText);
 writeFileSync(targetConfig,"throw new Error('TARGET_CONFIG_EXECUTED');");
 const paths=Object.keys(sources).map(name=>'src/'+name);
 for(const [name,content] of Object.entries(sources))writeFileSync(join(src,name),content);
 const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
 const adapters=createLocalReadOnlyAdapters({collectorRoot:collector,configPath:config,configSha256:hash(configText),lockfileSha256:hash(lockText)});
 return {adapters,target,paths,cleanup:()=>{
  for(const name of Object.keys(sources))unlinkSync(join(src,name));
  unlinkSync(targetConfig);rmdirSync(src);rmdirSync(target);unlinkSync(config);unlinkSync(lock);rmdirSync(collector);rmdirSync(temp);
 }};
}

test('source inline disables and rule overrides cannot hide host lint warnings',async()=>{
 const f=inlineDirectiveFixture({
  'disable.js':'/* eslint-disable no-unused-vars */\nconst hiddenDisable = 1;\n',
  'next.js':'/* eslint-disable-next-line no-unused-vars */\nconst hiddenNext = 1;\n',
  'override.js':'/* eslint no-unused-vars: off */\nconst hiddenOverride = 1;\n',
 });
 try{
  assert.deepEqual(await f.adapters.discover(f.target,f.paths),f.paths);
  const rows=await f.adapters.lint(f.target,f.paths);
  assert.equal(rows.length,3);
  for(const path of f.paths)assert.deepEqual(rows.find(row=>row.path===path),{path,errors:0,warnings:1});
 }finally{f.cleanup();}
});

test('source global directives cannot add globals beyond the host configuration',async()=>{
 const f=inlineDirectiveFixture({
  'source-global.js':'/* global SOURCE_DECLARED */\nHOST_ALLOWED();\nSOURCE_DECLARED();\n',
  'host-global.js':'HOST_ALLOWED();\n',
 });
 try{
  assert.deepEqual(await f.adapters.discover(f.target,f.paths),f.paths);
  const rows=await f.adapters.lint(f.target,f.paths);
  assert.deepEqual(rows.find(row=>row.path==='src/source-global.js'),{path:'src/source-global.js',errors:1,warnings:0});
  assert.deepEqual(rows.find(row=>row.path==='src/host-global.js'),{path:'src/host-global.js',errors:0,warnings:0});
 }finally{f.cleanup();}
});

test('v2 real adapter discovers and routes primary and browser paths without target directives',async()=>{
 const profile=await import('../server/release-lint-browser-profile.ts'),collectorRoot=resolve('.'),configPath=resolve('eslint.config.mjs'),lockPath=resolve('package-lock.json');
 const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex');
 const pins={browserProfileSourceSha256:hash(profile.browserProfileSourcePath()),browserProfileSha256:profile.browserProfileSha256(profile.createBrowserLintProfile())};
 const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-v2-route-')));assert.ok(temp.startsWith(tempRoot+sep));
 const target=join(temp,'target'),src=join(target,'src'),integrations=join(target,'integrations'),smartkpi=join(integrations,'smartkpi'),docs=join(target,'docs');
 mkdirSync(target);mkdirSync(src);mkdirSync(integrations);mkdirSync(smartkpi);mkdirSync(docs);
 const sources:Record<string,string>={
  'permissions.js':'/* eslint-disable no-undef */\n/* global FORGED */\nvoid FORGED;\n',
  'pm-auth.js':'void window;\n',
  'pm-operations.js':'void getKpiById;\nvoid UNKNOWN_OPERATION;\n',
  'script.js':'void SmartKpiAuth;\nvoid SmartKpiAdmin;\n',
  'pm-bridge.js':'void window;\n',
 };
 writeFileSync(join(src,'a.ts'),'export const a=1;');writeFileSync(join(docs,'note.md'),'# note');
 writeFileSync(join(target,'eslint.config.mjs'),"throw new Error('TARGET_CONFIG_EXECUTED');");
 for(const [name,content] of Object.entries(sources))writeFileSync(join(smartkpi,name),content);
 const jsPaths=profile.BROWSER_LINT_PATHS.map(path=>path),paths=['src/a.ts',...jsPaths,'docs/note.md'];
 const adapters=createLocalReadOnlyAdapters({collectorRoot,configPath,configSha256:hash(configPath),lockfileSha256:hash(lockPath),...pins});
 try{
  assert.deepEqual(await adapters.profileIdentity?.(),{sourceSha256:pins.browserProfileSourceSha256,profileSha256:pins.browserProfileSha256});
  assert.deepEqual(await adapters.discover(target,paths),['src/a.ts',...jsPaths]);
  const rows=await adapters.lint(target,paths);assert.equal(rows.length,paths.length);
  for(const path of paths){const row=rows.find(item=>item.path===path);assert.ok(row);
   const errors=['integrations/smartkpi/permissions.js','integrations/smartkpi/pm-operations.js','integrations/smartkpi/script.js'].includes(path)?1:0;
   assert.deepEqual(row,{path,errors,warnings:0,...(path==='docs/note.md'?{unsupported:true}:{})});
  }
 }finally{
  for(const name of Object.keys(sources))unlinkSync(join(smartkpi,name));unlinkSync(join(src,'a.ts'));unlinkSync(join(docs,'note.md'));
  unlinkSync(join(target,'eslint.config.mjs'));rmdirSync(smartkpi);rmdirSync(integrations);rmdirSync(src);rmdirSync(docs);rmdirSync(target);rmdirSync(temp);
 }
});

test('v2 real adapter rejects a path claimed by both host configs',async()=>{
 const profile=await import('../server/release-lint-browser-profile.ts'),collectorRoot=resolve('.'),lockPath=resolve('package-lock.json');
 const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex');
 const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-v2-overlap-')));assert.ok(temp.startsWith(tempRoot+sep));
 const target=join(temp,'target'),integrations=join(target,'integrations'),smartkpi=join(integrations,'smartkpi'),config=join(temp,'host.mjs');
 mkdirSync(target);mkdirSync(integrations);mkdirSync(smartkpi);const file=join(smartkpi,'script.js');writeFileSync(file,'void window;');
 writeFileSync(config,"export default [{files:['integrations/smartkpi/*.js'],rules:{'no-undef':'error'}}];\n");
 const adapters=createLocalReadOnlyAdapters({collectorRoot,configPath:config,configSha256:hash(config),lockfileSha256:hash(lockPath),
  browserProfileSourceSha256:hash(profile.browserProfileSourcePath()),browserProfileSha256:profile.browserProfileSha256(profile.createBrowserLintProfile())});
 try{
  await assert.rejects(()=>adapters.discover(target,['integrations/smartkpi/script.js']));
  await assert.rejects(()=>adapters.lint(target,['integrations/smartkpi/script.js']));
 }finally{unlinkSync(config);unlinkSync(file);rmdirSync(smartkpi);rmdirSync(integrations);rmdirSync(target);rmdirSync(temp);}
});

test('v2 browser profile reports actual iframe script diagnostics without hiding them',async()=>{
 const profile=await import('../server/release-lint-browser-profile.ts'),collectorRoot=resolve('.'),configPath=resolve('eslint.config.mjs'),lockPath=resolve('package-lock.json');
 const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex');
 const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-v2-real-js-')));assert.ok(temp.startsWith(tempRoot+sep));
 const target=join(temp,'target'),integrations=join(target,'integrations'),smartkpi=join(integrations,'smartkpi');mkdirSync(target);mkdirSync(integrations);mkdirSync(smartkpi);
 for(const path of profile.BROWSER_LINT_PATHS)copyFileSync(resolve(path),join(smartkpi,path.split('/').at(-1)!));
 const adapters=createLocalReadOnlyAdapters({collectorRoot,configPath,configSha256:hash(configPath),lockfileSha256:hash(lockPath),
  browserProfileSourceSha256:hash(profile.browserProfileSourcePath()),browserProfileSha256:profile.browserProfileSha256(profile.createBrowserLintProfile())});
 try{
  const paths=[...profile.BROWSER_LINT_PATHS];assert.deepEqual(await adapters.discover(target,paths),paths);
  const rows=await adapters.lint(target,paths),expected:Record<string,number>={'permissions.js':2,'pm-auth.js':0,'pm-operations.js':0,'script.js':26,'pm-bridge.js':0};
  assert.equal(rows.length,5);
  for(const row of rows){const name=row.path.split('/').at(-1);assert.ok(name);assert.equal(row.errors,expected[name]);assert.equal(row.warnings,0);}
 }finally{
  for(const path of profile.BROWSER_LINT_PATHS)unlinkSync(join(smartkpi,path.split('/').at(-1)!));
  rmdirSync(smartkpi);rmdirSync(integrations);rmdirSync(target);rmdirSync(temp);
 }
});

test('v2 keeps shared paths once across trees and rejects malformed inventory or rows',async()=>{
 const p={...policy(),schema:'smartkpi.lint-observation-policy.v2' as const,browserProfileSourceSha256:'a'.repeat(64),browserProfileSha256:'b'.repeat(64)};
 const f=fixture(),identity=async()=>({sourceSha256:p.browserProfileSourceSha256,profileSha256:p.browserProfileSha256});
 const adapters={...f.adapters,profileIdentity:identity};
 const ok=await observeReleaseLint(p,{baseline:'base',candidate:'candidate'},adapters);
 assert.equal(ok.status,'OBSERVED');assert.deepEqual(ok.inventory?.candidatePaths,['src/a.ts','src/critical.ts']);
 for(const bad of [
  {...adapters,discover:async()=>['src/a.ts','src/a.ts']},
  {...adapters,discover:async()=>['src/a.ts','src/not-in-tree.ts']},
  {...adapters,lint:async()=>[rows()[0],rows()[0]]},
 ]){
  const result=await observeReleaseLint(p,{baseline:'base',candidate:'candidate'},bad);
  assert.equal(result.status,'UNVERIFIED');assert.equal(result.lint,null);assert.equal(result.evidence,null);
 }
 const omitted={...p,lintPaths:['src/a.ts']};
 const missing=await observeReleaseLint(omitted,{baseline:'base',candidate:'candidate'},adapters);
 assert.equal(missing.status,'UNVERIFIED');assert.equal(missing.lint,null);assert.ok(missing.reasons.includes('ANALYZER_INVENTORY_MISMATCH'));
});

function isolatedHostFixture(withProfile:boolean,configText:string){
 const data=resolve('.data');mkdirSync(data,{recursive:true});
 const temp=realpathSync(mkdtempSync(join(data,'lint-host-profile-')));assert.ok(temp.startsWith(realpathSync(data)+sep));
 const host=join(temp,'host'),server=join(host,'server'),target=join(temp,'target'),src=join(target,'src');
 mkdirSync(host);mkdirSync(server);mkdirSync(target);mkdirSync(src);
 const observer=join(server,'release-lint-observation.ts'),profile=join(server,'release-lint-browser-profile.ts'),config=join(host,'eslint.config.mjs'),lock=join(host,'package-lock.json'),file=join(src,'a.ts'),marker=join(temp,'worker-started');
 copyFileSync(resolve('server/release-lint-observation.ts'),observer);
 if(withProfile)copyFileSync(resolve('server/release-lint-browser-profile.ts'),profile);
 writeFileSync(config,configText.replace('__MARKER__',JSON.stringify(marker)));writeFileSync(lock,'{}');writeFileSync(file,'export const a=1;');
 const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex');
 return {host,target,observer,profile,config,lock,file,marker,hash,cleanup:()=>{
  if(existsSync(marker))unlinkSync(marker);unlinkSync(file);rmdirSync(src);rmdirSync(target);
  if(withProfile)unlinkSync(profile);unlinkSync(observer);rmdirSync(server);unlinkSync(config);unlinkSync(lock);rmdirSync(host);rmdirSync(temp);
 }};
}

test('v1 adapter works without any browser profile module',async()=>{
 const f=isolatedHostFixture(false,"export default [{files:['**/*.ts'],rules:{'no-unused-vars':'warn'}}];\n");
 try{
  const module=await import(pathToFileURL(f.observer).href);
  const adapters=module.createLocalReadOnlyAdapters({collectorRoot:f.host,configPath:f.config,configSha256:f.hash(f.config),lockfileSha256:f.hash(f.lock)});
  assert.deepEqual(await adapters.discover(f.target,['src/a.ts']),['src/a.ts']);
  assert.deepEqual(await adapters.lint(f.target,['src/a.ts']),[{path:'src/a.ts',errors:0,warnings:0}]);
 }finally{f.cleanup();}
});

test('v2 worker rejects profile source changes during execution',async()=>{
 const config="import {writeFileSync} from 'node:fs';\nwriteFileSync(__MARKER__,'started');\nawait new Promise(resolve=>setTimeout(resolve,1200));\nexport default [{files:['**/*.ts'],rules:{'no-unused-vars':'warn'}}];\n";
 const f=isolatedHostFixture(true,config);let pending:Promise<string[]>|undefined;
 try{
  const module=await import(pathToFileURL(f.observer).href),profile=await import(pathToFileURL(f.profile).href);
  const adapters=module.createLocalReadOnlyAdapters({collectorRoot:f.host,configPath:f.config,configSha256:f.hash(f.config),lockfileSha256:f.hash(f.lock),
   browserProfileSourceSha256:f.hash(f.profile),browserProfileSha256:profile.browserProfileSha256(profile.createBrowserLintProfile())});
  const active:Promise<string[]>=adapters.discover(f.target,['src/a.ts']);pending=active;void active.catch(()=>{});
  const deadline=Date.now()+15000;while(!existsSync(f.marker)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
  assert.ok(existsSync(f.marker),'worker did not reach host config');
  writeFileSync(f.profile,readFileSync(f.profile,'utf8')+'\n// changed while worker runs\n');
  await assert.rejects(active,(error:unknown)=>error instanceof Error&&['ANALYZER_CONFIG_MISMATCH','ANALYZER_FAILED'].includes(error.message));
 }finally{if(pending)await pending.catch(()=>{});f.cleanup();}
});

test('discovery worker terminates on timeout and rejects crashes or malformed payloads',async()=>{
 assert.equal(typeof lintObserver.awaitInventoryWorker,'function');
 const stuck=new Worker('while(true){}',{eval:true});
 await assert.rejects(()=>lintObserver.awaitInventoryWorker(stuck,150),error=>error instanceof Error&&error.message==='ANALYZER_TIMEOUT');
 const crashing=new Worker("throw new Error('synthetic-private-secret')",{eval:true});
 await assert.rejects(()=>lintObserver.awaitInventoryWorker(crashing,5000),error=>error instanceof Error&&error.message==='ANALYZER_FAILED');
 const malformed=new Worker("require('node:worker_threads').parentPort.postMessage({ok:true,paths:'not-an-array'})",{eval:true});
 await assert.rejects(()=>lintObserver.awaitInventoryWorker(malformed,5000),error=>error instanceof Error&&error.message==='ANALYZER_RESULT_INVALID');
});

test('discovery worker rejects host config or lockfile changes during execution',async()=>{
 for(const changed of ['config','lock'] as const){
  const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-host-change-')));assert.ok(temp.startsWith(tempRoot+sep));
  const collector=join(temp,'collector'),target=join(temp,'target'),src=join(target,'src'),config=join(collector,'eslint.config.mjs'),lock=join(collector,'package-lock.json'),file=join(src,'a.ts');
  mkdirSync(collector);mkdirSync(target);mkdirSync(src);
  const configText="await new Promise(resolve=>setTimeout(resolve,600));\nexport default [{files:['**/*.ts'],rules:{'no-unused-vars':'warn'}}];\n",lockText='{}';
  writeFileSync(config,configText);writeFileSync(lock,lockText);writeFileSync(file,'export const a=1;');
  const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
  const adapters=createLocalReadOnlyAdapters({collectorRoot:collector,configPath:config,configSha256:hash(configText),lockfileSha256:hash(lockText)});
  const pending=adapters.discover(target,['src/a.ts']);
  const timer=setTimeout(()=>writeFileSync(changed==='config'?config:lock,changed==='config'?configText+'\n// changed':lockText+' '),100);
  try{await assert.rejects(pending,error=>error instanceof Error&&error.message==='ANALYZER_CONFIG_MISMATCH');}
  finally{clearTimeout(timer);unlinkSync(file);rmdirSync(src);rmdirSync(target);unlinkSync(config);unlinkSync(lock);rmdirSync(collector);rmdirSync(temp);}
 }
});

test('analyzer worker is terminated on timeout and does not leak worker errors',async()=>{
 const stuck=new Worker('while(true){}',{eval:true});
 await assert.rejects(()=>awaitAnalyzerWorker(stuck,150),error=>error instanceof Error&&error.message==='ANALYZER_TIMEOUT');
 const crashing=new Worker("throw new Error('synthetic-private-secret')",{eval:true});
 await assert.rejects(()=>awaitAnalyzerWorker(crashing,5000),error=>error instanceof Error&&error.message==='ANALYZER_FAILED');
});

test('analyzer worker rejects oversized results',async()=>{
 const worker=new Worker("require('node:worker_threads').parentPort.postMessage({ok:true,rows:'x'.repeat(5*1024*1024)})",{eval:true});
 await assert.rejects(()=>awaitAnalyzerWorker(worker,5000),error=>error instanceof Error&&error.message==='ANALYZER_RESULT_INVALID');
});

test('analyzer timeouts stay unverified with a sanitized reason',async()=>{
 const f=fixture();f.adapters.lint=async()=>{throw new Error('ANALYZER_TIMEOUT');};const result=await run(f);
 assert.equal(result.status,'UNVERIFIED');assert.equal(result.evidence,null);assert.ok(result.reasons.includes('ANALYZER_TIMEOUT'));
});

test('CLI fails closed for a missing policy and never echoes environment secrets',()=>{
 const script=resolve('scripts/observe-release-lint.ts'),secret='synthetic-canary-private';
 const child=spawnSync(process.execPath,['--experimental-strip-types',script,'--policy',join(tmpdir(),'missing-lint-policy.json'),'--baseline',resolve('.'),'--candidate',resolve('.')],
  {cwd:resolve('.'),encoding:'utf8',timeout:30000,env:{...process.env,TEST_SYNTHETIC_SECRET:secret}});
 assert.notEqual(child.status,0);const output=JSON.parse(child.stdout);
 assert.equal(output.status,'UNVERIFIED');assert.equal(output.evidence,null);assert.ok(output.reasons.includes('CLI_INPUT_INVALID'));
 assert.equal((child.stdout+child.stderr).includes(secret),false);
});

test('CLI rejects caller-provided trust flags and a policy inside collector source',()=>{
 const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-policy-path-')));assert.ok(temp.startsWith(tempRoot+sep));
 const base=join(temp,'base'),candidate=join(temp,'candidate'),targetPolicy=join(candidate,'policy.json');mkdirSync(base);mkdirSync(candidate);writeFileSync(targetPolicy,'{}');
 try{
  const script=resolve('scripts/observe-release-lint.ts'),root=resolve('.');
  const child=spawnSync(process.execPath,['--experimental-strip-types',script,'--policy',join(root,'package.json'),'--baseline',base,'--candidate',candidate],{cwd:root,encoding:'utf8',timeout:30000});
  assert.notEqual(child.status,0);const output=JSON.parse(child.stdout);assert.equal(output.status,'UNVERIFIED');assert.equal(output.evidence,null);
  assert.ok(output.reasons.includes('CLI_POLICY_PATH_INVALID'));
  const insideTarget=spawnSync(process.execPath,['--experimental-strip-types',script,'--policy',targetPolicy,'--baseline',base,'--candidate',candidate],{cwd:root,encoding:'utf8',timeout:30000});
  assert.notEqual(insideTarget.status,0);assert.ok(JSON.parse(insideTarget.stdout).reasons.includes('CLI_POLICY_PATH_INVALID'));
  const flag=spawnSync(process.execPath,['--experimental-strip-types',script,'--policy',join(root,'package.json'),'--baseline',base,'--candidate',candidate,'--host-verified'],{cwd:root,encoding:'utf8',timeout:30000});
  assert.notEqual(flag.status,0);const flagOutput=JSON.parse(flag.stdout);assert.equal(flagOutput.status,'UNVERIFIED');assert.equal(flagOutput.evidence,null);assert.ok(flagOutput.reasons.includes('CLI_INPUT_INVALID'));
 }finally{unlinkSync(targetPolicy);rmdirSync(base);rmdirSync(candidate);rmdirSync(temp);}
});

test('CLI rejects oversized external policies without echoing their contents',()=>{
 const tempRoot=realpathSync(tmpdir()),temp=realpathSync(mkdtempSync(join(tempRoot,'lint-policy-')));assert.ok(temp.startsWith(tempRoot+sep));
 const file=join(temp,'policy.json'),base=join(temp,'base'),candidate=join(temp,'candidate'),secret='synthetic-policy-private';
 mkdirSync(base);mkdirSync(candidate);writeFileSync(file,secret.repeat(6000));
 try{
  const root=resolve('.'),child=spawnSync(process.execPath,['--experimental-strip-types',resolve('scripts/observe-release-lint.ts'),'--policy',file,'--baseline',base,'--candidate',candidate],{cwd:root,encoding:'utf8',timeout:30000});
  assert.notEqual(child.status,0);const output=JSON.parse(child.stdout);assert.equal(output.status,'UNVERIFIED');assert.equal(output.evidence,null);
  assert.ok(output.reasons.includes('CLI_POLICY_TOO_LARGE'));
  assert.equal((child.stdout+child.stderr).includes(secret),false);
 }finally{unlinkSync(file);rmdirSync(base);rmdirSync(candidate);rmdirSync(temp);}
});
