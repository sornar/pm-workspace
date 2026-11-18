import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const script=resolve('scripts/write-ci-release-evidence.ts');
test('REL-02 CI receipt contains only commit-bound step outcomes and never claims PM UAT',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-ci-receipt-'));
 try{
  const run=spawnSync(process.execPath,['--experimental-strip-types',script],{
   cwd:dir,encoding:'utf8',
   env:{...process.env,GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'12345',GITHUB_EVENT_NAME:'push',
    UNIT_OUTCOME:'success',KPI_OUTCOME:'success',LINT_OUTCOME:'success',TYPECHECK_OUTCOME:'success',
    BUILD_OUTCOME:'success',POSTGRES_OUTCOME:'success',CSV_OUTCOME:'success',E2E_OUTCOME:'failure'},
  });
  assert.equal(run.status,0,run.stderr);
  const data=JSON.parse(readFileSync(join(dir,'release-evidence.ci.json'),'utf8'));
  assert.equal(data.gitCommitSha,'a'.repeat(40));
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
