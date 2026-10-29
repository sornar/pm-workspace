import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const verifier=resolve('scripts/verify-release-evidence.ts');
const environment={...process.env};
for(const key of Object.keys(environment))if(/^(GIT_|SMARTKPI_RELEASE_TRUST_FILE|GITHUB|GH_TOKEN|VERCEL|SUPABASE|NEXT_PUBLIC_SUPABASE|GOOGLE|DATABASE|POSTGRES|PGHOST|PGPORT|PGUSER|PGPASSWORD|SESSION_SECRET|CRON_SECRET|INTEGRATION_ENCRYPTION_KEY|NPM_TOKEN|NODE_AUTH_TOKEN|NODE_TEST_CONTEXT)/i.test(key))delete environment[key];
Object.assign(environment,{GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'});
const digest=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex');
const fixtureRoot=()=>{const root=process.env.SMARTKPI_CD04_TEST_TEMP_ROOT??tmpdir();assert.ok(isAbsolute(root));return root;};
function removeFixture(dir:string){
 if(!existsSync(dir))return;
 const actual=realpathSync(dir),parent=realpathSync(fixtureRoot());
 assert.equal(dirname(actual).toLowerCase(),parent.toLowerCase());
 assert.match(basename(actual),/^smartkpi-cd04-worktree-/);
 rmSync(actual,{recursive:true,force:true});
}
function fixture(){
 const dir=mkdtempSync(join(fixtureRoot(),'smartkpi-cd04-worktree-')),repo=join(dir,'repo');
 try{
  mkdirSync(join(repo,'docs'),{recursive:true});
  const contents=new Map([['docs/readme.txt',Buffer.from('Documentation fixture.\n')],['root.txt',Buffer.from('Root source fixture.\n')]]);
  for(const [path,value] of contents)writeFileSync(join(repo,path),value);
  const git=(...args:string[])=>{
   const p=spawnSync('git',['-C',repo,...args],{env:environment,encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024,windowsHide:true});
   assert.equal(p.status,0,p.stderr||p.error?.message);return p.stdout.trim();
  };
  git('init','--quiet');git('config','core.autocrlf','false');git('add','--','docs/readme.txt','root.txt');
  git('-c','user.name=CD04 Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','synthetic fixture');
  const sha=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}');
  function manifest(name:string,items:Array<{path:string;bytes:Buffer}>){
   items.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
   const aggregate=createHash('sha256');for(const item of items)aggregate.update(item.path+'\0'+digest(item.bytes)+'\n');
   const path=join(dir,name);writeFileSync(path,JSON.stringify({source:{candidateCommitSha:sha,candidateTreeSha:tree},selection:{selectedFiles:items.length,excludedFiles:0},fingerprints:{selectedSourceSha256:aggregate.digest('hex')},entries:items.map(item=>({path:item.path,selected:true,bytes:item.bytes.length,sha256:digest(item.bytes)}))}));return path;
  }
  const full=manifest('full-manifest.json',[...contents].map(([path,bytes])=>({path,bytes})));
  const partial=manifest('partial-manifest.json',[{path:'readme.txt',bytes:contents.get('docs/readme.txt')!}]);
  const run=(selectedManifest=full,candidate=repo,policy?:string)=>{
   const e={...environment};if(policy)e.SMARTKPI_RELEASE_TRUST_FILE=policy;
   const p=spawnSync(process.execPath,['--experimental-strip-types',verifier,selectedManifest,candidate,'--audit'],{cwd:process.cwd(),env:e,encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024,windowsHide:true});
   assert.equal(p.error,undefined);
   return {status:p.status,output:p.stdout?JSON.parse(p.stdout):null,error:p.stderr?JSON.parse(p.stderr):null};
  };
  return {dir,repo,git,run,full,partial,contents};
 }catch(error){removeFixture(dir);throw error;}
}
function withFixture(callback:(value:ReturnType<typeof fixture>)=>void){const f=fixture();try{callback(f);}finally{removeFixture(f.dir);}}

test('a clean complete checkout passes the diagnostic provenance audit',()=>withFixture(f=>{
 const result=f.run();assert.equal(result.status,0);assert.equal(result.output.provenance.pass,true);assert.equal(result.output.provenance.verifiedCount,2);assert.equal(result.output.releaseReady,false);
}));

test('an ordinarily modified tracked file fails provenance audit',()=>withFixture(f=>{
 appendFileSync(join(f.repo,'root.txt'),'ordinary change\n');assert.notEqual(f.git('status','--porcelain'),'');
 const result=f.run();assert.equal(result.status,1);assert.equal(result.output.provenance.pass,false);
}));

for(const kind of ['assume-unchanged','skip-worktree'] as const)test('rejects modified bytes hidden by '+kind,()=>withFixture(f=>{
 const flag=kind==='assume-unchanged'?'--assume-unchanged':'--skip-worktree';f.git('update-index',flag,'--','root.txt');
 appendFileSync(join(f.repo,'root.txt'),'hidden change\n');assert.equal(f.git('status','--porcelain'),'');
 const result=f.run();assert.equal(result.status,1);assert.equal(result.output.provenance.pass,false);assert.equal(result.output.releaseReady,false);
}));

test('rejects an unsupported index flag even before its file is changed',()=>withFixture(f=>{
 f.git('update-index','--assume-unchanged','--','root.txt');assert.equal(f.git('status','--porcelain'),'');
 const result=f.run();assert.equal(result.status,1);assert.equal(result.output.provenance.pass,false);
}));

test('rejects changed bytes that preserve Git cached size and mtime',()=>withFixture(f=>{
 f.git('config','core.trustctime','false');f.git('config','core.checkStat','minimal');
 const file=join(f.repo,'root.txt'),old=new Date('2020-01-01T00:00:00.000Z');utimesSync(file,old,old);f.git('update-index','--refresh','--','root.txt');
 const before=statSync(file),original=readFileSync(file),changed=Buffer.from(original);changed[0]^=1;writeFileSync(file,changed);utimesSync(file,old,old);
 assert.equal(statSync(file).size,before.size);assert.equal(Math.floor(statSync(file).mtimeMs),Math.floor(before.mtimeMs));assert.equal(f.git('ls-files','-v','--','root.txt').slice(0,1),'H');assert.equal(f.git('status','--porcelain'),'');
 const result=f.run();assert.equal(result.status,1);assert.equal(result.output.provenance.pass,false);
}));

test('a full manifest audits the complete repository when the input is a subdirectory',()=>withFixture(f=>{
 const result=f.run(f.full,join(f.repo,'docs'));assert.equal(result.status,0);assert.equal(result.output.provenance.pass,true);assert.equal(result.output.provenance.verifiedCount,2);
}));

test('a subdirectory input cannot make a partial tree look like the full candidate',()=>withFixture(f=>{
 const result=f.run(f.partial,join(f.repo,'docs'));assert.equal(result.status,1);assert.notEqual(result.output?.provenance?.pass,true);
}));

test('a subdirectory input cannot place the trust policy inside the candidate root',()=>withFixture(f=>{
 const policy=join(f.repo,'.git','synthetic-policy.json');writeFileSync(policy,'{}\n');
 const root=f.run(f.full,f.repo,policy);assert.equal(root.status,1);assert.equal(root.error.code,'TRUST_FILE_INSIDE_SOURCE_REJECTED');
 const child=f.run(f.full,join(f.repo,'docs'),policy);assert.equal(child.status,1);assert.equal(child.error.code,'TRUST_FILE_INSIDE_SOURCE_REJECTED');
}));
