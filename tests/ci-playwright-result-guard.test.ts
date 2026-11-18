import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,lstatSync,mkdtempSync,realpathSync,readdirSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import test from 'node:test';

async function evaluate(input:unknown,required:readonly string[]){
 try{return (await import('../scripts/ci-playwright-result-guard.ts')).evaluatePlaywrightResults(input,required);}
 catch(error){if((error as NodeJS.ErrnoException).code==='ERR_MODULE_NOT_FOUND')assert.fail('Playwright result guard is not implemented');throw error;}
}

const key=(spec:string,project:string)=>JSON.stringify([spec,project]);
const required=[key('spec-one','desktop')];
function complete(){
 return {suites:[{specs:[{id:'spec-one',ok:true,tests:[{
  projectId:'desktop',expectedStatus:'passed',status:'expected',annotations:[],
  results:[{status:'passed',retry:0,errors:[]}]
 }]}],suites:[]}],errors:[],stats:{expected:1,unexpected:0,flaky:0,skipped:0}};
}

function removeOwnedTemp(root:string){
 const actual=realpathSync(root);assert.equal(actual.toLowerCase(),resolve(root).toLowerCase());
 function remove(dir:string){
  const stat=lstatSync(dir),inside=relative(actual,dir);
  assert.ok(stat.isDirectory()&&!stat.isSymbolicLink()&&!isAbsolute(inside)&&inside!=='..'&&!inside.startsWith('..'+sep));
  assert.equal(realpathSync(dir).toLowerCase(),resolve(dir).toLowerCase());
  for(const name of readdirSync(dir)){
   const entry=join(dir,name),info=lstatSync(entry);assert.ok(!info.isSymbolicLink());
   assert.equal(realpathSync(entry).toLowerCase(),resolve(entry).toLowerCase());
   if(info.isDirectory())remove(entry);else{assert.ok(info.isFile());unlinkSync(entry);}
  }
  rmdirSync(dir);
 }
 remove(actual);
}

test('accepts one complete passing result for every required scenario',async()=>{
 assert.deepEqual(await evaluate(complete(),required),{pass:true,reasons:[]});
});

test('rejects missing, extra and duplicate scenario identities',async()=>{
 const missing=await evaluate(complete(),[...required,key('spec-two','desktop')]);
 assert.equal(missing.pass,false);assert.ok(missing.reasons.includes('SCENARIO_MISSING'));
 const extra=await evaluate(complete(),[key('other','desktop')]);
 assert.equal(extra.pass,false);assert.ok(extra.reasons.includes('SCENARIO_UNEXPECTED'));
 const duplicated=complete();duplicated.suites[0].specs.push(structuredClone(duplicated.suites[0].specs[0]));duplicated.stats.expected=2;
 const duplicate=await evaluate(duplicated,required);assert.equal(duplicate.pass,false);assert.ok(duplicate.reasons.includes('SCENARIO_DUPLICATE'));
});

test('distinguishes the same spec running in two projects',async()=>{
 const input=complete(),second=structuredClone(input.suites[0].specs[0].tests[0]);second.projectId='mobile';
 input.suites[0].specs[0].tests.push(second);input.stats.expected=2;
 assert.deepEqual(await evaluate(input,[...required,key('spec-one','mobile')]),{pass:true,reasons:[]});
});

test('rejects skipped, interrupted, failed, and unexpected results',async()=>{
 for(const status of ['skipped','interrupted','failed','timedOut']){
  const input=complete();input.suites[0].specs[0].tests[0].results[0].status=status;
  const result=await evaluate(input,required);assert.equal(result.pass,false);assert.ok(result.reasons.includes('SCENARIO_NOT_PASSED'));
 }
 const expectedSkip=complete();expectedSkip.suites[0].specs[0].tests[0].expectedStatus='skipped';
 assert.equal((await evaluate(expectedSkip,required)).pass,false);
 const reportedFlaky=complete();reportedFlaky.suites[0].specs[0].tests[0].status='flaky';
 assert.equal((await evaluate(reportedFlaky,required)).pass,false);
});

test('rejects unaccounted retries and zero-result scenarios',async()=>{
 const retried=complete();retried.suites[0].specs[0].tests[0].results[0].retry=1;
 assert.equal((await evaluate(retried,required)).pass,false);
 const multiple=complete();multiple.suites[0].specs[0].tests[0].results.push(structuredClone(multiple.suites[0].specs[0].tests[0].results[0]));
 assert.equal((await evaluate(multiple,required)).pass,false);
 const empty=complete();empty.suites[0].specs[0].tests[0].results=[];
 const result=await evaluate(empty,required);assert.equal(result.pass,false);assert.ok(result.reasons.includes('SCENARIO_NOT_PASSED'));
});

test('rejects malformed or incomplete reports and invalid required inventories',async()=>{
 for(const input of [null,{}, {suites:[],errors:[],stats:{expected:0,unexpected:0,flaky:0,skipped:0}},
  {...complete(),errors:[{message:'global error'}]}, {...complete(),stats:{expected:2,unexpected:0,flaky:0,skipped:0}}]){
  assert.equal((await evaluate(input,required)).pass,false);
 }
 for(const selection of [[],[required[0],required[0]],['not a scenario key']])assert.equal((await evaluate(complete(),selection)).pass,false);
 const cycle:Record<string,unknown>={specs:[],suites:[]};cycle.suites=[cycle];
 assert.equal((await evaluate({...complete(),suites:[cycle]},required)).pass,false);
});

test('rejects an excessively wide suite without throwing',async()=>{
 const input={...complete(),suites:[{specs:[],suites:Array.from({length:200000},()=>({specs:[]}))}]};
 const result=await evaluate(input,required);assert.equal(result.pass,false);assert.ok(result.reasons.includes('REPORT_INVALID'));
});

test('accepts the JSON reporter shape from an isolated real Playwright test',async()=>{
 const parent=realpathSync(process.cwd()),dir=mkdtempSync(join(parent,'.ci-pw-result-'));
 const config=join(dir,'playwright.config.cjs'),fixture=join(dir,'example.spec.cjs'),output=join(dir,'results');
 const temp=mkdtempSync(join(dir,'temp-'));
 assert.equal(dirname(realpathSync(dir)).toLowerCase(),parent.toLowerCase());
 try{
  writeFileSync(config,"module.exports={testDir:'.',testMatch:'*.spec.cjs',outputDir:'results',workers:1,retries:0,projects:[{name:'desktop'}]};\n",{flag:'wx'});
  writeFileSync(fixture,"const {test,expect}=require('@playwright/test');test.describe('fixture suite',()=>test('actual case',()=>expect(2+2).toBe(4)));\n",{flag:'wx'});
  const env:NodeJS.ProcessEnv={NODE_ENV:'test',TEMP:temp,TMP:temp};
  for(const name of ['PATH','Path','PATHEXT','SystemRoot','WINDIR','ComSpec'])if(process.env[name]!==undefined)env[name]=process.env[name];
  const cli=join(parent,'node_modules','@playwright','test','cli.js');
  const run=spawnSync(process.execPath,[cli,'test','--config',config,'--reporter=json'],{cwd:dir,env,encoding:'utf8',timeout:30000,maxBuffer:1000000,windowsHide:true});
  assert.ifError(run.error);assert.equal(run.status,0,run.stderr);
  type Suite={specs:{id:string;title:string;tests:{projectId:string}[]}[];suites?:Suite[]};
  const report=JSON.parse(run.stdout) as {suites:Suite[]};
  const all:Suite[]=[...report.suites],specs:Suite['specs']=[];
  while(all.length){const suite=all.pop()!;specs.push(...suite.specs);all.push(...suite.suites??[]);}
  assert.equal(specs.length,1);assert.equal(specs[0].title,'actual case');assert.equal(specs[0].tests.length,1);
  assert.deepEqual(await evaluate(report,[key(specs[0].id,specs[0].tests[0].projectId)]),{pass:true,reasons:[]});
 }finally{
  for(const file of [fixture,config])if(existsSync(file)){
   const stat=lstatSync(file);assert.ok(stat.isFile()&&!stat.isSymbolicLink());assert.equal(realpathSync(file).toLowerCase(),resolve(file).toLowerCase());unlinkSync(file);
  }
  if(existsSync(output)){
   const stat=lstatSync(output);assert.ok(stat.isDirectory()&&!stat.isSymbolicLink());assert.equal(realpathSync(output).toLowerCase(),resolve(output).toLowerCase());
   const lastRun=join(output,'.last-run.json');
   if(existsSync(lastRun)){
    const resultStat=lstatSync(lastRun);assert.ok(resultStat.isFile()&&!resultStat.isSymbolicLink());
    assert.equal(realpathSync(lastRun).toLowerCase(),resolve(lastRun).toLowerCase());unlinkSync(lastRun);
   }
   assert.deepEqual(readdirSync(output),[]);rmdirSync(output);
  }
  if(existsSync(temp))removeOwnedTemp(temp);
  assert.equal(realpathSync(dir).toLowerCase(),resolve(dir).toLowerCase());rmdirSync(dir);
 }
});
