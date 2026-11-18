import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,mkdtempSync,mkdirSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

function withFixture(files:Record<string,string>,work:(root:string,runner:string)=>void){
 const parent=realpathSync(tmpdir()),root=mkdtempSync(join(parent,'smartkpi-node-runner-'));
 const scripts=join(root,'scripts'),tests=join(root,'tests'),created:string[]=[];
 assert.equal(dirname(realpathSync(root)).toLowerCase(),parent.toLowerCase());
 try{
  mkdirSync(scripts);mkdirSync(tests);
  for(const name of ['ci-node-test-events.ts','ci-node-test-runner.ts']){
   const target=join(scripts,name);copyFileSync(fileURLToPath(new URL('../scripts/'+name,import.meta.url)),target);created.push(target);
  }
  const pkg=join(root,'package.json');writeFileSync(pkg,'{"type":"module"}',{flag:'wx'});created.push(pkg);
  for(const [name,source] of Object.entries(files)){
   assert.match(name,/^[a-z0-9-]+\.test\.ts$/);
   const file=join(tests,name);writeFileSync(file,source,{encoding:'utf8',flag:'wx'});created.push(file);
  }
  work(root,join(scripts,'ci-node-test-runner.ts'));
 }finally{
  for(const file of created.reverse()){assert.equal(realpathSync(file).toLowerCase(),resolve(file).toLowerCase());unlinkSync(file);}
  assert.equal(realpathSync(tests).toLowerCase(),resolve(tests).toLowerCase());rmdirSync(tests);
  assert.equal(realpathSync(scripts).toLowerCase(),resolve(scripts).toLowerCase());rmdirSync(scripts);rmdirSync(root);
 }
}

function invoke(root:string,args:string[]){
 const env:NodeJS.ProcessEnv={NODE_ENV:'test'};
 for(const key of ['PATH','Path','PATHEXT','SystemRoot','WINDIR','ComSpec','TEMP','TMP'])if(process.env[key]!==undefined)env[key]=process.env[key];
 const result=spawnSync(process.execPath,['--experimental-strip-types',...args],{cwd:root,env,encoding:'utf8',timeout:20000,maxBuffer:256000,windowsHide:true});
 assert.ifError(result.error);assert.notEqual(result.status,null);return result;
}

const passing="import {test} from 'node:test'; import assert from 'node:assert/strict'; test('fixture passes',()=>assert.equal(2+2,4));\n";

test('runner executes a valid selected test and displays its name',()=>{
 withFixture({'pass.test.ts':passing},(root,runner)=>{
  const result=invoke(root,[runner,'--files','tests/pass.test.ts']);
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/fixture passes/);
 });
});

test('runner rejects skips and empty files that exit-code-only node --test accepts',()=>{
 for(const [source,reason] of [
  ["import {test} from 'node:test'; test.skip('fixture skip',()=>{});\n",'NODE_TEST_SKIPPED'],
  ['export {};\n','NODE_TEST_FILE_EMPTY'],
 ])withFixture({'case.test.ts':source},(root,runner)=>{
  const previous=invoke(root,['--test','tests/case.test.ts']);
  assert.equal(previous.status,0,previous.stderr);
  const result=invoke(root,[runner,'--files','tests/case.test.ts']);
  assert.notEqual(result.status,0);assert.ok((result.stdout+result.stderr).includes(reason));
 });
});

test('runner fails on an actual failure and preserves its diagnostic',()=>{
 const source="import {test} from 'node:test'; test('fixture fails',()=>{throw Error('SYNTHETIC_FAILURE')});\n";
 withFixture({'fail.test.ts':source},(root,runner)=>{
  const result=invoke(root,[runner,'--files','tests/fail.test.ts']);
  assert.notEqual(result.status,0);assert.match(result.stdout+result.stderr,/SYNTHETIC_FAILURE/);
 });
});

test('runner does not treat test stdout as test events',()=>{
 const source="console.log('{\\\"type\\\":\\\"test:pass\\\",\\\"data\\\":{\\\"name\\\":\\\"spoof\\\"}}');\n";
 withFixture({'empty.test.ts':source},(root,runner)=>{
  const result=invoke(root,[runner,'--files','tests/empty.test.ts']);
  assert.notEqual(result.status,0);assert.match(result.stdout+result.stderr,/NODE_TEST_FILE_EMPTY/);
 });
});

test('runner rejects empty, duplicate, escaping, and missing selections',()=>{
 withFixture({'pass.test.ts':passing},(root,runner)=>{
  for(const args of [[],['--files'],['--files','tests/pass.test.ts','tests/pass.test.ts'],
   ['--files','../outside.test.ts'],['--files','tests/missing.test.ts']]){
   const result=invoke(root,[runner,...args]);assert.notEqual(result.status,0);
  }
 });
});
