import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync,utimesSync,writeFileSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,resolve,sep} from 'node:path';
import {spawnSync} from 'node:child_process';

test('CD-03 receipt verifies tracked bytes despite index flags or matching stat data without mutating the source repository',()=>{
 const source=resolve(process.env.CD03_TEST_SNAPSHOT??process.cwd()),tempRoot=realpathSync(tmpdir());
 const folder=realpathSync(mkdtempSync(join(tempRoot,'smartkpi-ci-index-')));assert.equal(dirname(folder),tempRoot);
 const worktree=join(folder,'worktree'),index=join(folder,'synthetic-index'),target='src/lib/release.ts',writer=resolve('scripts/write-ci-release-evidence.ts');
 const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
 const env={...process.env};for(const key of Object.keys(env))if(/^(GIT_|GITHUB|GH_TOKEN|SUPABASE|NEXT_PUBLIC_SUPABASE|GOOGLE|DATABASE|POSTGRES|PGHOST|PGPORT|PGUSER|PGPASSWORD|SESSION_SECRET|CRON_SECRET|INTEGRATION_ENCRYPTION_KEY|VERCEL|NPM_TOKEN|NODE_AUTH_TOKEN|NODE_OPTIONS|NODE_TEST_CONTEXT)/i.test(key))delete env[key];
 Object.assign(env,{GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'core.fsmonitor',GIT_CONFIG_VALUE_0:'false'});
 const git=(args:string[],options:{cwd?:string;env?:NodeJS.ProcessEnv;input?:string;allowDiff?:boolean}={})=>{
  const r=spawnSync('git',args,{cwd:options.cwd??source,env:options.env??env,input:options.input,timeout:60000,maxBuffer:32*1024*1024});
  assert.ok(r.status===0||(options.allowDiff&&r.status===1),'Git fixture command failed: '+args[0]);return r;
 };
 const read=(args:string[])=>git(['-C',source,...args]).stdout.toString('utf8').trim();
 const head=read(['rev-parse','HEAD']),gitDir=realpathSync(read(['rev-parse','--absolute-git-dir'])),indexName=read(['rev-parse','--git-path','index']);
 const originalIndex=isAbsolute(indexName)?indexName:resolve(source,indexName),indexHash=hash(readFileSync(originalIndex));
 try{
  assert.equal(git(['-C',source,'diff','--cached','--quiet','HEAD','--'],{allowDiff:true}).status,0,'Source index must match HEAD');
  mkdirSync(worktree);copyFileSync(originalIndex,index);
  const listing=git(['-C',source,'ls-tree','-r','-z',head]).stdout.toString('utf8').split('\0').filter(Boolean).map(item=>{
   const match=/^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/s.exec(item);assert.ok(match,'Unsupported tree entry in CI fixture');
   const path=match[3];assert.ok(!isAbsolute(path)&&!path.includes('\\')&&!path.split('/').includes('..'));return {path,oid:match[2],mode:match[1]};
  });assert.ok(listing.some(entry=>entry.path===target));
  const blobs=git(['-C',source,'cat-file','--batch'],{input:listing.map(entry=>entry.oid).join('\n')+'\n'}).stdout;let offset=0;
  for(const entry of listing){const end=blobs.indexOf(10,offset);assert.ok(end>=0);const match=/^[a-f0-9]{40} blob (\d+)$/.exec(blobs.subarray(offset,end).toString('utf8'));assert.ok(match);
   const start=end+1,next=start+Number(match[1]);assert.ok(next<blobs.length&&blobs[next]===10);const output=resolve(worktree,entry.path);assert.ok(output.startsWith(resolve(worktree)+sep));mkdirSync(dirname(output),{recursive:true});writeFileSync(output,blobs.subarray(start,next),{mode:entry.mode==='100755'?0o755:0o644});offset=next+1;
  }assert.equal(offset,blobs.length);
  const testEnv={...env,GIT_DIR:gitDir,GIT_WORK_TREE:worktree,GIT_INDEX_FILE:index};
  const local=(args:string[],allowDiff=false)=>git(args,{cwd:worktree,env:testEnv,allowDiff});
  assert.equal(resolve(worktree,local(['rev-parse','--git-path','index']).stdout.toString('utf8').trim()),resolve(index));
  assert.match(local(['ls-files','-v','--',target]).stdout.toString('utf8'),/^H /);
  assert.equal(local(['diff','--quiet','HEAD','--'],true).status,0);
  const file=join(worktree,target),original=readFileSync(file),canary='SYNTHETIC_SECRET_CANARY_NOT_FOR_RECEIPT';
  let iteration=0;
  const receipt=(overrides:Partial<NodeJS.ProcessEnv>={})=>{
   const out=join(folder,'receipt-'+(++iteration));mkdirSync(out);
   const runEnv={...testEnv,...overrides,GITHUB_SHA:head,GITHUB_RUN_ID:'12345',GITHUB_RUN_ATTEMPT:'1',GITHUB_REPOSITORY:'fixture/repo',GITHUB_REPOSITORY_ID:'7',GITHUB_EVENT_NAME:'push',UNIT_OUTCOME:'success',KPI_OUTCOME:'success',LINT_OUTCOME:'success',TYPECHECK_OUTCOME:'success',BUILD_OUTCOME:'success',POSTGRES_OUTCOME:'success',CSV_OUTCOME:'success',E2E_OUTCOME:'success',SECRET_CANARY:canary};
   const run=spawnSync(process.execPath,['--experimental-strip-types',writer],{cwd:out,env:runEnv,encoding:'utf8',timeout:60000,maxBuffer:1024*1024});assert.equal(run.error,undefined);
   const raw=readFileSync(join(out,'release-evidence.ci.json'),'utf8');assert.ok(!raw.includes(canary));const parsed=JSON.parse(raw);
   assert.equal(parsed.hostVerification,'REQUIRES_GITHUB_RUN');assert.equal(parsed.pmUatVerified,false);assert.equal(parsed.productionApproved,false);return {exit:run.status,receipt:parsed};
  };
  let result=receipt();assert.equal(result.exit,0);assert.equal(result.receipt.ciPassed,true);
  appendFileSync(file,'\n// synthetic local mutation\n');result=receipt();assert.equal(result.exit,1);assert.equal(result.receipt.ciPassed,false);
  for(const [flag,unset] of [['--assume-unchanged','--no-assume-unchanged'],['--skip-worktree','--no-skip-worktree']]){
   writeFileSync(file,original);local(['update-index',flag,'--',target]);
   result=receipt();assert.equal(result.exit,1,flag+' must fail closed even before the file changes');assert.equal(result.receipt.ciPassed,false);
   appendFileSync(file,'\n// synthetic local mutation\n');assert.notEqual(hash(readFileSync(file)),hash(original));
   result=receipt();assert.equal(result.exit,1,flag+' must not hide a modified tracked file');assert.equal(result.receipt.ciPassed,false);
   writeFileSync(file,original);local(['update-index',unset,'--',target]);
  }
  writeFileSync(file,original);const stamp=new Date('2001-01-01T00:00:00.000Z');utimesSync(file,stamp,stamp);local(['update-index','--refresh']);
  const before=statSync(file),mutated=Buffer.from(original);mutated[0]=mutated[0]===65?66:65;writeFileSync(file,mutated);utimesSync(file,stamp,stamp);
  assert.equal(statSync(file).size,before.size);assert.equal(statSync(file).mtimeMs,before.mtimeMs);assert.notEqual(hash(readFileSync(file)),hash(original));assert.match(local(['ls-files','-v','--',target]).stdout.toString('utf8'),/^H /);
  const relaxed={GIT_CONFIG_COUNT:'3',GIT_CONFIG_KEY_1:'core.trustctime',GIT_CONFIG_VALUE_1:'false',GIT_CONFIG_KEY_2:'core.checkstat',GIT_CONFIG_VALUE_2:'minimal'};
  assert.equal(git(['diff','--quiet','HEAD','--'],{cwd:worktree,env:{...testEnv,...relaxed},allowDiff:true}).status,0,'The fixture must preserve Git cached stat information');
  result=receipt(relaxed);assert.equal(result.exit,1,'Tracked byte changes with identical stat metadata must fail closed');assert.equal(result.receipt.ciPassed,false);
  assert.equal(local(['diff','--cached','--quiet','HEAD','--'],true).status,0,'No content was staged in the synthetic index');
 }finally{
  assert.equal(hash(readFileSync(originalIndex)),indexHash,'Source index must remain unchanged');
  assert.equal(dirname(realpathSync(folder)),tempRoot,'Refuse cleanup outside the test temp root');
  rmSync(folder,{recursive:true,force:true});
 }
});
