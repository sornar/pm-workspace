import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const workflow=readFileSync(resolve('.github/workflows/verify.yml'),'utf8');
const entrypoint=resolve('tests/ci-release-evidence.test.ts');

function git(dir:string,args:string[]){
 const result=spawnSync('git',['-C',dir,...args],{encoding:'utf8',timeout:30000});
 assert.equal(result.error,undefined);
 assert.equal(result.status,0,result.stderr);
 return result.stdout.trim();
}

function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-sec01-binding-'));
 try{
  mkdirSync(join(dir,'.github','workflows'),{recursive:true});
  writeFileSync(join(dir,'.github','workflows','verify.yml'),workflow);
  git(dir,['init','--quiet']);
  git(dir,['config','core.autocrlf','false']);
  git(dir,['add','.github/workflows/verify.yml']);
  git(dir,['-c','user.name=CI Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','synthetic fixture']);
  return {dir,head:git(dir,['rev-parse','HEAD'])};
 }catch(error){removeFixture(dir);throw error;}
}

function removeFixture(dir:string){
 const target=realpathSync(dir),temp=realpathSync(tmpdir());
 assert.equal(dirname(target).toLowerCase(),temp.toLowerCase());
 assert.match(basename(target),/^smartkpi-sec01-binding-/);
 rmSync(target,{recursive:true,force:true});
}

function runGuard(dir:string,eventSha:string,workflowSha:string,eventName='push'){
 const env:NodeJS.ProcessEnv={...process.env,GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:eventName,GITHUB_SHA:eventSha,GITHUB_WORKFLOW_SHA:workflowSha};
 delete env.NODE_TEST_CONTEXT;
 const result=spawnSync(process.execPath,[
  '--experimental-strip-types','--test','--test-name-pattern=REL-02 CI artifact retention',entrypoint,
 ],{cwd:dir,encoding:'utf8',timeout:30000,maxBuffer:1024*1024,env});
 assert.equal(result.error,undefined);
 assert.match(result.stdout+result.stderr,/REL-02 CI artifact retention/);
 return result;
}

test('SEC-01 rejects an artifact check performed on a different checkout than the GitHub event',()=>{
 const {dir,head}=fixture();
 try{
  const eventSha='f'.repeat(40);
  assert.notEqual(head,eventSha);
  const result=runGuard(dir,eventSha,eventSha);
  assert.notEqual(result.status,0,'The artifact check accepted a checkout different from the GitHub event.');
  assert.match(result.stdout+result.stderr,/CI_ARTIFACT_POLICY_REJECTED/);
 }finally{removeFixture(dir);}
});

test('SEC-01 rejects an artifact check when the executing workflow commit differs from the checkout',()=>{
 const {dir,head}=fixture();
 try{
  const workflowSha='f'.repeat(40);
  assert.notEqual(head,workflowSha);
  const result=runGuard(dir,head,workflowSha);
  assert.notEqual(result.status,0,'The artifact check accepted a different workflow commit.');
  assert.match(result.stdout+result.stderr,/CI_ARTIFACT_POLICY_REJECTED/);
 }finally{removeFixture(dir);}
});

test('SEC-01 accepts matching checkout and workflow identities for supported GitHub events',()=>{
 const {dir,head}=fixture();
 try{
  for(const event of ['push','pull_request']){
   const result=runGuard(dir,head,head,event);
   assert.equal(result.status,0,result.stdout+result.stderr);
  }
 }finally{removeFixture(dir);}
});

test('SEC-01 rejects an unsupported GitHub event even when the commit identities match',()=>{
 const {dir,head}=fixture();
 try{
  const result=runGuard(dir,head,head,'pull_request_target');
  assert.notEqual(result.status,0,'The artifact check accepted an unsupported GitHub event.');
  assert.match(result.stdout+result.stderr,/CI_ARTIFACT_POLICY_REJECTED/);
 }finally{removeFixture(dir);}
});

test('SEC-01 rejects missing GitHub commit metadata',()=>{
 const {dir,head}=fixture();
 try{
  for(const [eventSha,workflowSha] of [['',head],[head,'']]){
   const result=runGuard(dir,eventSha,workflowSha);
   assert.notEqual(result.status,0,'The artifact check accepted missing commit metadata.');
   assert.match(result.stdout+result.stderr,/CI_ARTIFACT_POLICY_REJECTED/);
  }
 }finally{removeFixture(dir);}
});

test('SEC-01 rejects a workflow added outside the checked-out commit',()=>{
 const {dir,head}=fixture();
 try{
  writeFileSync(join(dir,'.github','workflows','extra.yml'),'name: Other\non: [push]\njobs:\n  other:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo safe\n');
  const result=runGuard(dir,head,head);
  assert.notEqual(result.status,0,'The artifact check accepted an untracked workflow.');
  assert.match(result.stdout+result.stderr,/CI_ARTIFACT_POLICY_REJECTED/);
 }finally{removeFixture(dir);}
});

test('SEC-01 accepts a tracked workflow without an additional artifact upload',()=>{
 const {dir}=fixture();
 try{
  const extra=join(dir,'.github','workflows','extra.yml');
  writeFileSync(extra,'name: Other\non: [push]\njobs:\n  other:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo safe\n');
  git(dir,['add','.github/workflows/extra.yml']);
  git(dir,['-c','user.name=CI Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','synthetic additional workflow']);
  const head=git(dir,['rev-parse','HEAD']);
  const result=runGuard(dir,head,head);
  assert.equal(result.status,0,result.stdout+result.stderr);
 }finally{removeFixture(dir);}
});

test('SEC-01 rejects a workflow removed from the checked-out commit',()=>{
 const {dir}=fixture();
 try{
  const extra=join(dir,'.github','workflows','extra.yml');
  writeFileSync(extra,'name: Other\non: [push]\njobs:\n  other:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo safe\n');
  git(dir,['add','.github/workflows/extra.yml']);
  git(dir,['-c','user.name=CI Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','synthetic additional workflow']);
  const head=git(dir,['rev-parse','HEAD']);
  unlinkSync(extra);
  const result=runGuard(dir,head,head);
  assert.notEqual(result.status,0,'The artifact check accepted a missing tracked workflow.');
  assert.match(result.stdout+result.stderr,/CI_ARTIFACT_POLICY_REJECTED/);
 }finally{removeFixture(dir);}
});

test('SEC-01 rejects a workflow file changed after the matching checkout',()=>{
 const {dir}=fixture();
 try{
  const file=join(dir,'.github','workflows','verify.yml');
  const unsafe=workflow+'\n      - uses: actions/upload-artifact@v4\n        if: always()\n        with:\n          name: fixture-extra\n          path: fixture-output/example.txt\n';
  writeFileSync(file,unsafe);
  git(dir,['add','.github/workflows/verify.yml']);
  git(dir,['-c','user.name=CI Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','synthetic changed workflow']);
  const head=git(dir,['rev-parse','HEAD']);
  writeFileSync(file,workflow);
  const result=runGuard(dir,head,head);
  assert.notEqual(result.status,0,'The artifact check accepted a modified workflow file.');
  assert.match(result.stdout+result.stderr,/CI_ARTIFACT_POLICY_REJECTED/);
 }finally{removeFixture(dir);}
});

test('SEC-01 rejects a replaced workflow even when Git marks it assume-unchanged',()=>{
 const {dir}=fixture();
 try{
  const file=join(dir,'.github','workflows','verify.yml');
  const unsafe=workflow+'\n      - uses: actions/upload-artifact@v4\n        if: always()\n        with:\n          name: fixture-extra\n          path: fixture-output/example.txt\n';
  writeFileSync(file,unsafe);
  git(dir,['add','.github/workflows/verify.yml']);
  git(dir,['-c','user.name=CI Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','synthetic changed workflow']);
  const head=git(dir,['rev-parse','HEAD']);
  git(dir,['update-index','--assume-unchanged','.github/workflows/verify.yml']);
  writeFileSync(file,workflow);
  const result=runGuard(dir,head,head);
  assert.notEqual(result.status,0,'The artifact check trusted a replaced assume-unchanged workflow.');
  assert.match(result.stdout+result.stderr,/CI_ARTIFACT_POLICY_REJECTED/);
 }finally{removeFixture(dir);}
});
