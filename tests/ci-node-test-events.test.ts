import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {lstatSync,mkdtempSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

async function gateFor(files:readonly string[],cwd:string){
 try{return (await import('../scripts/ci-node-test-events.ts')).createNodeTestEventGate(files,cwd);}
 catch(error){if((error as NodeJS.ErrnoException).code==='ERR_MODULE_NOT_FOUND')assert.fail('Node test event gate is not implemented');throw error;}
}

async function withFiles<T>(contents:Record<string,string>,work:(files:string[],dir:string)=>Promise<T>):Promise<T>{
 const parent=realpathSync(process.cwd()),dir=mkdtempSync(join(parent,'.ci-node-events-')),files:string[]=[];
 assert.equal(dirname(realpathSync(dir)).toLowerCase(),parent.toLowerCase());
 try{
  for(const [name,source] of Object.entries(contents)){
   assert.match(name,/^[a-z0-9-]+\.test\.mjs$/);
   const file=join(dir,name);writeFileSync(file,source,{encoding:'utf8',flag:'wx'});files.push(file);
  }
  return await work(files,dir);
 }finally{
  for(const file of files){const stat=lstatSync(file);assert.ok(stat.isFile()&&!stat.isSymbolicLink());assert.equal(realpathSync(file).toLowerCase(),resolve(file).toLowerCase());unlinkSync(file);}
  assert.equal(realpathSync(dir).toLowerCase(),resolve(dir).toLowerCase());rmdirSync(dir);
 }
}

async function inspect(contents:Record<string,string>){
 return withFiles(contents,async(files,dir)=>{
  const driver=join(dir,'driver.mjs');
  const moduleUrl=pathToFileURL(resolve(process.cwd(),'scripts/ci-node-test-events.ts')).href;
  const source=`import {run} from 'node:test';\nimport {createNodeTestEventGate} from ${JSON.stringify(moduleUrl)};\nconst files=${JSON.stringify(files)},cwd=${JSON.stringify(dir)};\nconst gate=createNodeTestEventGate(files,cwd);\nfor await(const event of run({files,concurrency:false,execArgv:['--experimental-strip-types']}))gate.observe(event);\nconsole.log(JSON.stringify(gate.finish()));\n`;
  writeFileSync(driver,source,{encoding:'utf8',flag:'wx'});
  try{
   const env:NodeJS.ProcessEnv={NODE_ENV:'test'};
   for(const key of ['PATH','Path','PATHEXT','SystemRoot','WINDIR','ComSpec','TEMP','TMP'])if(process.env[key]!==undefined)env[key]=process.env[key];
   const result=spawnSync(process.execPath,['--experimental-strip-types',driver],{cwd:dir,env,encoding:'utf8',timeout:20000,maxBuffer:256000,windowsHide:true});
   assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
   assert.doesNotMatch(result.stderr,/being called recursively|skipping running files/i);
   return JSON.parse(result.stdout) as {pass:boolean;reasons:string[]};
  }finally{
   const stat=lstatSync(driver);assert.ok(stat.isFile()&&!stat.isSymbolicLink());
   assert.equal(realpathSync(driver).toLowerCase(),resolve(driver).toLowerCase());unlinkSync(driver);
  }
 });
}

const passing="import {test} from 'node:test'; import assert from 'node:assert/strict'; test('real case',()=>assert.equal(2+2,4));\n";

test('accepts a selected file only when its real test passes',async()=>{
 assert.deepEqual(await inspect({'pass.test.mjs':passing}),{pass:true,reasons:[]});
});

test('rejects static and runtime skips and TODO results',async()=>{
 for(const [source,reason] of [
  ["import {test} from 'node:test'; test.skip('static skip',()=>{});\n",'NODE_TEST_SKIPPED'],
  ["import {test} from 'node:test'; test('dynamic skip',t=>t.skip('not run'));\n",'NODE_TEST_SKIPPED'],
  ["import {test} from 'node:test'; test.todo('unfinished');\n",'NODE_TEST_TODO'],
 ]){
  const result=await inspect({'skip.test.mjs':source});
  assert.equal(result.pass,false);assert.ok(result.reasons.includes(reason),result.reasons.join(', '));
 }
});

test('rejects a failed test',async()=>{
 const result=await inspect({'fail.test.mjs':"import {test} from 'node:test'; import assert from 'node:assert/strict'; test('failure',()=>assert.equal(1,2));\n"});
 assert.equal(result.pass,false);assert.ok(result.reasons.includes('NODE_TEST_FAILED'));
});

test('rejects an aborted test',async()=>{
 const result=await inspect({'cancelled.test.mjs':"import {test} from 'node:test'; const c=new AbortController();c.abort();test('cancelled',{signal:c.signal},()=>{});\n"});
 assert.equal(result.pass,false);assert.ok(result.reasons.includes('NODE_TEST_FAILED'));
});

test('a no-op test can pass the diagnostic and does not establish meaningful assertions',async()=>{
 const result=await inspect({'noop.test.mjs':"import {test} from 'node:test'; test('no assertions',()=>{});\n"});
 assert.deepEqual(result,{pass:true,reasons:[]});
});

test('a file-level pass event is not a real test',async()=>{
 const result=await inspect({'empty.test.mjs':'export {};\n'});
 assert.equal(result.pass,false);assert.ok(result.reasons.includes('NODE_TEST_FILE_EMPTY'));
});

test('every selected file needs a real test, even when another file passes',async()=>{
 const result=await inspect({'pass.test.mjs':passing,'empty.test.mjs':'export {};\n'});
 assert.equal(result.pass,false);assert.ok(result.reasons.includes('NODE_TEST_FILE_EMPTY'));
});

test('test stdout cannot impersonate a passing event',async()=>{
 const result=await inspect({'empty.test.mjs':"process.stdout.write('{\\\"type\\\":\\\"test:pass\\\"}\\n');\n"});
 assert.equal(result.pass,false);assert.ok(result.reasons.includes('NODE_TEST_FILE_EMPTY'));
});

test('accepts a real test inside a passing suite',async()=>{
 const source="import {describe,it} from 'node:test'; import assert from 'node:assert/strict'; describe('group',()=>it('case',()=>assert.equal(2+2,4)));\n";
 assert.deepEqual(await inspect({'nested.test.mjs':source}),{pass:true,reasons:[]});
});

test('terminal plan count matches top-level results across files and suites',async()=>{
 const grouped="import {test,describe,it} from 'node:test';test('first',()=>{});test('second',()=>{});describe('group',()=>it('nested',()=>{}));\n";
 assert.deepEqual(await inspect({'group.test.mjs':grouped,'other.test.mjs':passing}),{pass:true,reasons:[]});
});

test('rejects inconsistent, duplicated, or prematurely emitted terminal plans',async()=>{
 const file=resolve(process.cwd(),'tests/example.test.ts');
 const passed={type:'test:pass',data:{file,name:'a real case',nesting:0,line:1,column:2,details:{type:'test'}}};
 const plan=(count:number)=>({type:'test:plan',data:{nesting:0,count}});
 const positive=await gateFor(['tests/example.test.ts'],process.cwd());positive.observe(passed);positive.observe(plan(1));
 assert.equal(positive.finish().pass,true);
 for(const sequence of [[passed,plan(0)],[passed,plan(2)],[passed,plan(1),plan(1)],[plan(1),passed]]){
  const gate=await gateFor(['tests/example.test.ts'],process.cwd());for(const event of sequence)gate.observe(event);
  assert.equal(gate.finish().pass,false);
 }
});

test('empty or duplicate selected files and malformed events fail closed',async()=>{
 const empty=await gateFor([],process.cwd());assert.equal(empty.finish().pass,false);
 const duplicate=await gateFor(['tests/example.test.ts','tests/example.test.ts'],process.cwd());assert.equal(duplicate.finish().pass,false);
 const gate=await gateFor(['tests/example.test.ts'],process.cwd());
 gate.observe({type:'test:pass',data:{name:'missing file and detail'}});
 const result=gate.finish();assert.equal(result.pass,false);
 assert.ok(result.reasons.includes('NODE_PASS_INVALID'));
 assert.ok(result.reasons.includes('NODE_TEST_STREAM_INCOMPLETE'));
});
