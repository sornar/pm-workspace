import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const script=resolve('scripts/write-ci-release-evidence.ts');
function gitFixture(dir:string){
 const git=(args:string[])=>{
  const result=spawnSync('git',['-C',dir,...args],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);return result.stdout.trim();
 };
 git(['init','--quiet']);writeFileSync(join(dir,'fixture.txt'),'fixture\n');git(['add','fixture.txt']);
 git(['-c','user.name=CI Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','synthetic fixture']);
 return git(['rev-parse','HEAD']);
}
test('REL-02 CI receipt contains only commit-bound step outcomes and never claims PM UAT',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-ci-receipt-'));
 try{
  const candidate=gitFixture(dir);
  const run=spawnSync(process.execPath,['--experimental-strip-types',script],{
   cwd:dir,encoding:'utf8',
   env:{...process.env,GITHUB_SHA:candidate,GITHUB_RUN_ID:'12345',GITHUB_EVENT_NAME:'push',GITHUB_REPOSITORY:'fixture/repo',GITHUB_REPOSITORY_ID:'7',GITHUB_RUN_ATTEMPT:'2',
    UNIT_OUTCOME:'success',KPI_OUTCOME:'success',LINT_OUTCOME:'success',TYPECHECK_OUTCOME:'success',
    BUILD_OUTCOME:'success',POSTGRES_OUTCOME:'success',CSV_OUTCOME:'success',E2E_OUTCOME:'failure'},
  });
  assert.equal(run.status,0,run.stderr);
  const data=JSON.parse(readFileSync(join(dir,'release-evidence.ci.json'),'utf8'));
  assert.equal(data.gitCommitSha,candidate);
  assert.equal(data.hostVerification,'REQUIRES_GITHUB_RUN');
  assert.equal(data.steps.find((x:{check:string})=>x.check==='UNIT').status,'PASS');
  assert.equal(data.steps.find((x:{check:string})=>x.check==='E2E').status,'FAIL');
  assert.equal(data.ciPassed,false);
  assert.equal(data.pmUatVerified,false);
  assert.equal(data.productionApproved,false);
  assert.ok(!JSON.stringify(data).includes('PASSWORD'));
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('REL-02 CI receipt does not trust missing SHA or missing test outcomes',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-ci-receipt-'));
 try{
  const run=spawnSync(process.execPath,['--experimental-strip-types',script],{
   cwd:dir,encoding:'utf8',
   env:{...process.env,GITHUB_SHA:'not-a-commit',GITHUB_RUN_ID:'',UNIT_OUTCOME:''},
  });
  assert.notEqual(run.status,0);
  const data=JSON.parse(readFileSync(join(dir,'release-evidence.ci.json'),'utf8'));
  assert.equal(data.gitCommitSha,null);
  assert.equal(data.ciPassed,false);
  assert.equal(data.steps.find((x:{check:string})=>x.check==='UNIT').status,'NOT_RUN');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('REL-02 CI artifact retention uses only the reviewed JSON receipt, never broad browser traces',()=>{
 const workflow=readFileSync(resolve('.github/workflows/verify.yml'),'utf8');
 assert.match(workflow,/name: ci-release-evidence/);
 assert.match(workflow,/path: release-evidence\.ci\.json/);
 assert.match(workflow,/if: always\(\)/);
 assert.doesNotMatch(workflow,/playwright-report\/|test-results\/|\.data\//);
});

test('CD-03 CI receipt records repository/attempt/PR merge context without treating local generation as hosted proof',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-ci-v2-'));
 try{
  const eventFile=join(dir,'event.json');writeFileSync(eventFile,JSON.stringify({number:13,pull_request:{head:{sha:'b'.repeat(40)},base:{sha:'c'.repeat(40)}}}));
  const candidate=gitFixture(dir);
  const env={...process.env,GITHUB_SHA:candidate,GITHUB_RUN_ID:'11',GITHUB_REPOSITORY:'fixture/repo',
   GITHUB_REPOSITORY_ID:'7',GITHUB_RUN_ATTEMPT:'2',GITHUB_EVENT_NAME:'pull_request',GITHUB_EVENT_PATH:eventFile,
   UNIT_OUTCOME:'success',KPI_OUTCOME:'success',LINT_OUTCOME:'success',TYPECHECK_OUTCOME:'success',
   BUILD_OUTCOME:'success',POSTGRES_OUTCOME:'success',CSV_OUTCOME:'success',E2E_OUTCOME:'success',SECRET_CANARY:'do-not-export-this'};
  const run=spawnSync(process.execPath,['--experimental-strip-types',script],{cwd:dir,encoding:'utf8',env});
  assert.equal(run.status,0,run.stderr);
  const text=readFileSync(join(dir,'release-evidence.ci.json'),'utf8'),data=JSON.parse(text);
  assert.equal(data.schema,'smartkpi.ci-release-evidence.v2');assert.equal(data.repositoryId,7);assert.equal(data.runAttempt,2);
  assert.deepEqual(data.pullRequest,{number:13,headSha:'b'.repeat(40),baseSha:'c'.repeat(40),mergeSha:candidate});
  assert.equal(data.hostVerification,'REQUIRES_GITHUB_RUN');assert.equal(data.pmUatVerified,false);
  assert.doesNotMatch(text,/do-not-export-this|SECRET_CANARY/);
  const unsupported=spawnSync(process.execPath,['--experimental-strip-types',script],{cwd:dir,encoding:'utf8',env:{...env,GITHUB_EVENT_NAME:'pull_request_target'}});
  assert.equal(unsupported.status,1);assert.equal(JSON.parse(readFileSync(join(dir,'release-evidence.ci.json'),'utf8')).ciPassed,false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('CD-03 CI writer rejects a different checked-out HEAD and modified tracked source',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-ci-head-'));
 try{
  const candidate=gitFixture(dir);
  const env={...process.env,GITHUB_SHA:'f'.repeat(40),GITHUB_RUN_ID:'11',GITHUB_REPOSITORY:'fixture/repo',
   GITHUB_REPOSITORY_ID:'7',GITHUB_RUN_ATTEMPT:'2',GITHUB_EVENT_NAME:'push',
   UNIT_OUTCOME:'success',KPI_OUTCOME:'success',LINT_OUTCOME:'success',TYPECHECK_OUTCOME:'success',
   BUILD_OUTCOME:'success',POSTGRES_OUTCOME:'success',CSV_OUTCOME:'success',E2E_OUTCOME:'success'};
  const wrong=spawnSync(process.execPath,['--experimental-strip-types',script],{cwd:dir,encoding:'utf8',env});
  assert.equal(wrong.status,1);assert.equal(JSON.parse(readFileSync(join(dir,'release-evidence.ci.json'),'utf8')).ciPassed,false);
  writeFileSync(join(dir,'fixture.txt'),'changed after tests\n');
  const dirty=spawnSync(process.execPath,['--experimental-strip-types',script],{cwd:dir,encoding:'utf8',env:{...env,GITHUB_SHA:candidate}});
  assert.equal(dirty.status,1);assert.equal(JSON.parse(readFileSync(join(dir,'release-evidence.ci.json'),'utf8')).ciPassed,false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
