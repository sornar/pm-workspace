import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const reviewedWorkflow=readFileSync(resolve('.github/workflows/verify.yml'),'utf8');
const existingGuardTest=resolve('tests/ci-release-evidence.test.ts');

/** Execute the CI-facing test against a synthetic workflow in a private temporary directory. */
function runArtifactGuard(workflow:string,additional:Record<string,string>={}){
 const root=mkdtempSync(join(tmpdir(),'smartkpi-artifact-guard-'));
 const github=join(root,'.github'),workflows=join(github,'workflows'),file=join(workflows,'verify.yml');
 const created:string[]=[];
 try{
  mkdirSync(workflows,{recursive:true});
  writeFileSync(file,workflow);
  for(const [name,content] of Object.entries(additional)){
   assert.match(name,/^[a-z0-9-]+\.ya?ml$/);
   const path=join(workflows,name);
   writeFileSync(path,content);
   created.push(path);
  }
  const env={...process.env};
  delete env.NODE_TEST_CONTEXT;
  // Parser fixtures are not GitHub checkouts; the parent CI test checks the real checkout identity.
  delete env.GITHUB_ACTIONS;
  const result=spawnSync(process.execPath,[
   '--experimental-strip-types','--test','--test-name-pattern=REL-02 CI artifact retention',existingGuardTest,
  ],{cwd:root,encoding:'utf8',timeout:30000,maxBuffer:1024*1024,env});
  assert.equal(result.error,undefined,'The guard test must execute rather than time out.');
  const output=result.stdout+result.stderr;
  assert.match(output,/REL-02 CI artifact retention/,'The child must actually execute the intended guard test.');
  assert.doesNotMatch(output,/skipping running files/);
  return {status:result.status,output};
 }finally{
  for(const path of created)if(existsSync(path))unlinkSync(path);
  if(existsSync(file))unlinkSync(file);
  if(existsSync(workflows))rmdirSync(workflows);
  if(existsSync(github))rmdirSync(github);
  rmdirSync(root);
 }
}

test('SEC-01 permits the reviewed JSON-only workflow',()=>{
 const result=runArtifactGuard(reviewedWorkflow);
 assert.equal(result.status,0,result.output);
});

test('SEC-01 rejects a second artifact upload even when the reviewed JSON upload remains',()=>{
 const additionalUpload=`
      - uses: actions/upload-artifact@v4
        with:
          name: unintended-log
          path: logs/private.txt
`;
 const result=runArtifactGuard(reviewedWorkflow+additionalUpload);
 assert.notEqual(result.status,0,'An additional artifact upload must fail the CI guard.\n'+result.output);
 assert.match(result.output,/CI_ARTIFACT_POLICY_REJECTED/);
});

test('SEC-01 rejects a workflow that explicitly switches to YAML 1.1 semantics',()=>{
 const result=runArtifactGuard('%YAML 1.1\n---\n'+reviewedWorkflow);
 assert.notEqual(result.status,0,'Unsupported YAML directives must fail closed.\n'+result.output);
 assert.match(result.output,/CI_ARTIFACT_POLICY_REJECTED/);
});

test('SEC-01 accepts ordinary YAML quoting without changing the allowed artifact',()=>{
 const equivalent=reviewedWorkflow
  .replace('uses: actions/upload-artifact@v4','uses: "actions/upload-artifact@v4"')
  .replace('path: release-evidence.ci.json','path: "release-evidence.ci.json"');
 const result=runArtifactGuard(equivalent);
 assert.equal(result.status,0,result.output);
});

test('SEC-01 rejects an additional path hidden in a multiline upload',()=>{
 const modified=reviewedWorkflow.replace(
  'path: release-evidence.ci.json',
  'path: |\n            release-evidence.ci.json\n            logs/private.txt',
 );
 const result=runArtifactGuard(modified);
 assert.notEqual(result.status,0,result.output);
 assert.match(result.output,/CI_ARTIFACT_POLICY_REJECTED/);
});

test('SEC-01 rejects a second uploader even when it uses the allowed path',()=>{
 const extra=`
      - uses: "actions/upload-artifact@v4"
        if: always()
        with:
          name: ci-release-evidence-attempt-\${{ github.run_attempt }}
          path: release-evidence.ci.json
          if-no-files-found: error
          retention-days: 14
`;
 const result=runArtifactGuard(reviewedWorkflow+extra);
 assert.notEqual(result.status,0,result.output);
 assert.match(result.output,/CI_ARTIFACT_POLICY_REJECTED/);
});

test('SEC-01 inspects other workflows for artifact uploads',()=>{
 const extra=`name: Other
on: [push]
jobs:
  other:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/upload-artifact@v4
        with:
          name: extra
          path: logs/private.txt
`;
 const result=runArtifactGuard(reviewedWorkflow,{'extra.yml':extra});
 assert.notEqual(result.status,0,result.output);
 assert.match(result.output,/CI_ARTIFACT_POLICY_REJECTED/);
});

test('SEC-01 allows an additional workflow that has no action upload',()=>{
 const extra=`name: Other
on: [push]
jobs:
  other:
    runs-on: ubuntu-latest
    steps:
      - run: echo safe
`;
 const result=runArtifactGuard(reviewedWorkflow,{'extra.yaml':extra});
 assert.equal(result.status,0,result.output);
});

test('SEC-01 fails closed for unknown actions and reusable workflows',()=>{
 for(const extra of [
  '\n      - uses: ./local-action\n',
  '\n  reusable:\n    uses: example/repo/.github/workflows/upload.yml@main\n',
 ]){
  const result=runArtifactGuard(reviewedWorkflow+extra);
  assert.notEqual(result.status,0,result.output);
  assert.match(result.output,/CI_ARTIFACT_POLICY_REJECTED/);
 }
});

test('SEC-01 rejects aliases and duplicate keys without echoing workflow contents',()=>{
 const alias='private-canary: &action actions/checkout@v4\n'+reviewedWorkflow+'\n      - uses: *action\n';
 const duplicate=reviewedWorkflow.replace('path: release-evidence.ci.json',
  'path: release-evidence.ci.json\n          path: private-canary');
 for(const modified of [alias,duplicate]){
  const result=runArtifactGuard(modified);
  assert.notEqual(result.status,0,result.output);
  assert.match(result.output,/CI_ARTIFACT_POLICY_REJECTED/);
  assert.doesNotMatch(result.output,/private-canary/);
 }
});
