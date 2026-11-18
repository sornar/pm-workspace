import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {spawn} from 'node:child_process';
import {lstat,mkdir,mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {KpiService} from '../server/kpi-protocol.ts';
import {FileStore,Repository} from '../server/store.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {httpHarness} from './http-harness.ts';
import {envelope,fixture as workspaceFixture,NOW} from './fixtures.ts';

const actor={id:'synthetic-member',name:'Synthetic member',role:'MEMBER'};
const row={id:10,name:'Synthetic KPI',owner:'Synthetic owner',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:0,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{},remark:'Synthetic'};
const mutableFs=createRequire(import.meta.url)('node:fs/promises') as {
 rename:(from:string,to:string)=>Promise<void>;
 writeFile:(file:string,data:string,encoding:string)=>Promise<void>;
 readFile:(file:string,encoding:string)=>Promise<string>;
};
const owner='smartkpi-demo-uncertain-test-v1';

async function fixture(){
 const parent=await realpath(tmpdir()),dir=await mkdtemp(join(parent,'smartkpi-kpi-uncertain-'));
 if(dirname(dir)!==parent||await realpath(dir)!==dir)throw Error('UNSAFE_FIXTURE');
 await writeFile(join(dir,'owner.marker'),owner,{flag:'wx'});
 return {dir,parent,target:join(dir,'kpis.json')};
}
async function cleanup(f:{dir:string;parent:string}){
 if(!resolve(f.dir).startsWith(f.parent+sep)||dirname(f.dir)!==f.parent||await realpath(f.dir)!==f.dir
  ||await readFile(join(f.dir,'owner.marker'),'utf8')!==owner)throw Error('UNSAFE_CLEANUP');
 for(const name of await readdir(f.dir)){
  if(!['owner.marker','kpis.json','kpis.json.tmp'].includes(name))throw Error('UNEXPECTED_FIXTURE_FILE');
  const p=join(f.dir,name),stat=await lstat(p);
  if(!stat.isFile()||stat.isSymbolicLink()||await realpath(p)!==p)throw Error('UNSAFE_FIXTURE_FILE');
  await unlink(p);
 }
 await rmdir(f.dir);
}
async function cleanupNested(f:{dir:string},nested:string){
 const stat=await lstat(nested);
 if(dirname(nested)!==f.dir||!stat.isDirectory()||stat.isSymbolicLink()||await realpath(nested)!==nested)throw Error('UNSAFE_NESTED_FIXTURE');
 for(const name of await readdir(nested)){
  if(!['kpis.json','kpis.json.tmp'].includes(name))throw Error('UNEXPECTED_NESTED_FIXTURE');
  const p=join(nested,name),entry=await lstat(p);
  if(!entry.isFile()||entry.isSymbolicLink()||await realpath(p)!==p)throw Error('UNSAFE_NESTED_FILE');
  await unlink(p);
 }
 await rmdir(nested);
}
function injectRename(target:string,when:'before'|'after'){
 const original=mutableFs.rename;let calls=0;
 mutableFs.rename=async(from,to)=>{
  if(resolve(to)!==resolve(target))throw Error('UNEXPECTED_RENAME');
  calls++;
  if(calls===1){if(when==='after')await original(from,to);throw Object.assign(Error('SYNTHETIC_RENAME_FAILURE'),{code:'EPERM'});}
  return original(from,to);
 };
 syncBuiltinESMExports();
 return {calls:()=>calls,restore:()=>{mutableFs.rename=original;syncBuiltinESMExports();}};
}
function injectPartialWrite(target:string){
 const original=mutableFs.writeFile;let calls=0;
 mutableFs.writeFile=async(file,data,encoding)=>{
  if(resolve(file)!==resolve(target+'.tmp'))throw Error('UNEXPECTED_WRITE');
  calls++;await original(file,data.slice(0,12),encoding);
  throw Object.assign(Error('SYNTHETIC_PARTIAL_WRITE'),{code:'EPERM'});
 };
 syncBuiltinESMExports();
 return {calls:()=>calls,restore:()=>{mutableFs.writeFile=original;syncBuiltinESMExports();}};
}
function gate(){let release!:()=>void;const promise=new Promise<void>(resolvePromise=>{release=resolvePromise;});return {promise,release};}
async function bounded<T>(promise:Promise<T>):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('SYNTHETIC_GATE_TIMEOUT')),10000);})]);}
 finally{if(timer)clearTimeout(timer);}
}
const uncertain=(error:unknown)=>{
 const value=error as {code?:string;status?:number;outcome?:string};
 return value?.code==='WRITE_UNCERTAIN'&&value.status===503&&value.outcome==='unknown';
};
async function seeded(target:string){
 const store=new DemoKpiStore(target),service=new KpiService(store);
 const [saved]=await service.execute(actor,{requestId:'synthetic-seed-01',command:{type:'save',rows:[row],expected:{10:null}}});
 return {store,service,saved};
}
const update=(revision:string)=>({requestId:'synthetic-update-01',command:{type:'save',rows:[{...row,actual:42}],expected:{10:revision}}});
async function reopen(target:string,request:ReturnType<typeof update>){
 const env:NodeJS.ProcessEnv={NODE_ENV:'test',...Object.fromEntries(['PATH','Path','PATHEXT','SystemRoot','WINDIR','COMSPEC','ComSpec','TEMP','TMP']
  .filter(name=>process.env[name]!==undefined).map(name=>[name,process.env[name]!]))};
 const helper=fileURLToPath(new URL('./support/demo-kpi-reopen.ts',import.meta.url));
 return new Promise<{outcome:string;replayActual:number;rows:number;receiptPresent:boolean;audit:number}>((resolvePromise,reject)=>{
  const child=spawn(process.execPath,['--experimental-strip-types',helper],{env,stdio:['pipe','pipe','pipe'],windowsHide:true});
  let stdout='',stderr='',settled=false;const timer=setTimeout(()=>child.kill(),15000);
  child.stdout.on('data',chunk=>{stdout+=chunk;});child.stderr.on('data',chunk=>{stderr+=chunk;});
  child.once('error',error=>{if(!settled){settled=true;clearTimeout(timer);reject(error);}});
  child.once('close',(code,signal)=>{if(settled)return;settled=true;clearTimeout(timer);
   if(code!==0||signal){reject(Error(`SYNTHETIC_REOPEN_FAILED ${code} ${signal} ${stderr}`));return;}
   try{resolvePromise(JSON.parse(stdout));}catch(error){reject(error);}
  });
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({target,actor,request}));
 });
}

test('post-rename error blocks queued and later access without erasing the committed receipt',async()=>{
 const f=await fixture();let injection:ReturnType<typeof injectRename>|undefined;
 try{
  const {store,service,saved}=await seeded(f.target),second=new DemoKpiStore(f.target);
  await second.list(10,0);
  const request=update(saved.revision);injection=injectRename(f.target,'after');
  const first=service.execute(actor,request),queued=service.outcome(actor,request.requestId);
  const [a,b]=await Promise.allSettled([first,queued]);
  assert.equal(a.status,'rejected');if(a.status==='rejected')assert.ok(uncertain(a.reason));
  assert.equal(b.status,'rejected');if(b.status==='rejected')assert.ok(uncertain(b.reason));
  assert.equal(injection.calls(),1);
  const disk=await readFile(f.target,'utf8'),parsed=JSON.parse(disk);
  assert.equal(parsed.rows[0].actual,42);assert.ok(parsed.receipts[actor.id+':'+request.requestId]);assert.equal(parsed.audit.length,2);
  await assert.rejects(service.outcome(actor,request.requestId),uncertain);
  await assert.rejects(store.get([10]),uncertain);await assert.rejects(store.list(10,0),uncertain);
  await assert.rejects(new KpiService(second).outcome(actor,request.requestId),uncertain);
  await assert.rejects(new KpiService(new DemoKpiStore(f.target)).execute(actor,request),uncertain);
  assert.equal(await readFile(f.target,'utf8'),disk);assert.equal(injection.calls(),1);
  assert.deepEqual(await reopen(f.target,request),{outcome:'completed',replayActual:42,rows:1,receiptPresent:true,audit:2});
 }finally{injection?.restore();await cleanup(f);}
});

test('pre-rename error preserves the old snapshot and blocks stale outcome or retry',async()=>{
 const f=await fixture();let injection:ReturnType<typeof injectRename>|undefined;
 try{
  const {store,service,saved}=await seeded(f.target),before=await readFile(f.target,'utf8'),request=update(saved.revision);
  injection=injectRename(f.target,'before');
  await assert.rejects(service.execute(actor,request),uncertain);
  await assert.rejects(service.outcome(actor,request.requestId),uncertain);
  await assert.rejects(store.list(10,0),uncertain);
  await assert.rejects(service.execute(actor,request),uncertain);
  assert.equal(await readFile(f.target,'utf8'),before);assert.equal(injection.calls(),1);
  assert.deepEqual(await reopen(f.target,request),{outcome:'unfinished',replayActual:42,rows:1,receiptPresent:true,audit:2});
 }finally{injection?.restore();await cleanup(f);}
});

test('partial temporary-file write blocks the instance and preserves the destination',async()=>{
 const f=await fixture();let injection:ReturnType<typeof injectPartialWrite>|undefined;
 try{
  const {store,service,saved}=await seeded(f.target),before=await readFile(f.target,'utf8'),request=update(saved.revision);
  injection=injectPartialWrite(f.target);
  await assert.rejects(service.execute(actor,request),uncertain);
  await assert.rejects(service.outcome(actor,request.requestId),uncertain);
  await assert.rejects(store.list(10,0),uncertain);
  assert.equal(await readFile(f.target,'utf8'),before);assert.equal(injection.calls(),1);
  assert.equal((await readFile(f.target+'.tmp','utf8')).length,12);
 }finally{injection?.restore();await cleanup(f);}
});

test('a business conflict before persistence does not poison the demo store',async()=>{
 const f=await fixture();try{
  const {service,saved}=await seeded(f.target),request=update('wrong-revision');
  let original:{code?:string;message?:string;status?:number}|undefined;
  await assert.rejects(service.execute(actor,request),(error:unknown)=>{
   original=error as typeof original;return original?.code==='KPI_CONFLICT';
  });
  await assert.rejects(service.execute(actor,request),(error:unknown)=>{
   const replay=error as {code?:string;message?:string;status?:number};
   assert.equal(replay.code,original?.code);assert.equal(replay.message,original?.message);assert.equal(replay.status,original?.status);
   return true;
  });
  await assert.rejects(service.execute(actor,update(saved.revision)),(error:unknown)=>(error as {code?:string}).code==='IDEMPOTENCY_CONFLICT');
  assert.equal((await service.outcome(actor,request.requestId)).status,'rejected');
  const corrected={...update(saved.revision),requestId:'synthetic-update-02'};
  const result=await service.execute(actor,corrected);assert.equal(result[0].actual,42);
  assert.equal((await service.outcome(actor,corrected.requestId)).status,'completed');
  assert.equal((await service.outcome(actor,request.requestId)).status,'rejected');
 }finally{await cleanup(f);}
});

test('callback and serialization errors discard cloned mutations without poisoning the store',async()=>{
 const f=await fixture();try{
  const {store,service,saved}=await seeded(f.target),before=await readFile(f.target,'utf8');
  await assert.rejects(store.transaction(async tx=>{
   await tx.writeDocument('synthetic','discard',{value:'not committed'});
   await tx.audit({action:'SYNTHETIC_DISCARD'});throw Error('SYNTHETIC_BUSINESS_ERROR');
  }),/SYNTHETIC_BUSINESS_ERROR/);
  assert.equal(await readFile(f.target,'utf8'),before);
  const cyclic:Record<string,unknown>={};cyclic.self=cyclic;
  await assert.rejects(store.transaction(tx=>tx.writeDocument('synthetic','cycle',cyclic)),TypeError);
  assert.equal(await readFile(f.target,'utf8'),before);
  const result=await service.execute(actor,update(saved.revision));assert.equal(result[0].actual,42);
  const disk=JSON.parse(await readFile(f.target,'utf8'));
  assert.equal(disk.docs['synthetic:discard'],undefined);assert.equal(disk.docs['synthetic:cycle'],undefined);
  assert.equal(disk.audit.length,2);
 }finally{await cleanup(f);}
});

test('a sequential stale instance cannot read or overwrite another instance\'s commit',async()=>{
 const f=await fixture();try{
  const {service,saved}=await seeded(f.target),oldStore=new DemoKpiStore(f.target);await oldStore.list(10,0);
  await service.execute(actor,update(saved.revision));const disk=await readFile(f.target,'utf8');
  await assert.rejects(oldStore.list(10,0),uncertain);
  await assert.rejects(new KpiService(oldStore).outcome(actor,'synthetic-update-01'),uncertain);
  assert.equal(await readFile(f.target,'utf8'),disk);
  const current=new DemoKpiStore(f.target);assert.equal((await current.list(10,0))[0].actual,42);
 }finally{await cleanup(f);}
});

test('a delayed initial snapshot is rejected if another instance commits before it is used',async()=>{
 const f=await fixture(),captured=gate(),release=gate();const original=mutableFs.readFile;let pending:Promise<unknown>|undefined;
 try{
  const {service,saved}=await seeded(f.target);
  mutableFs.readFile=async(file,encoding)=>{
   const value=await original(file,encoding);
   if(resolve(file)===resolve(f.target)){captured.release();await release.promise;}
   return value;
  };syncBuiltinESMExports();
  pending=new DemoKpiStore(f.target).list(10,0);void pending.catch(()=>{});await bounded(captured.promise);
  await service.execute(actor,update(saved.revision));release.release();
  await assert.rejects(bounded(pending),uncertain);
 }finally{release.release();if(pending)await Promise.allSettled([pending]);mutableFs.readFile=original;syncBuiltinESMExports();await cleanup(f);}
});

test('a read during another instance\'s active write fails without latching that write',async()=>{
 const f=await fixture(),started=gate(),release=gate();const original=mutableFs.writeFile;let first:Promise<unknown>|undefined;
 try{
  const {store,service,saved}=await seeded(f.target),other=new DemoKpiStore(f.target);await other.list(10,0);
  mutableFs.writeFile=async(file,data,encoding)=>{
   if(resolve(file)!==resolve(f.target+'.tmp'))throw Error('UNEXPECTED_WRITE');
   await original(file,data,encoding);started.release();await release.promise;
  };syncBuiltinESMExports();
  first=service.execute(actor,update(saved.revision));void first.catch(()=>{});await bounded(started.promise);
  await assert.rejects(other.list(10,0),uncertain);release.release();await bounded(first);
  const rows=await store.list(10,0);assert.equal(rows[0].actual,42);rows[0].actual=999;
  assert.equal((await store.list(10,0))[0].actual,42);
  const selected=await store.get([10]);selected[0].actual=999;assert.equal((await store.get([10]))[0].actual,42);
 }finally{release.release();if(first)await Promise.allSettled([first]);mutableFs.writeFile=original;syncBuiltinESMExports();await cleanup(f);}
});

test('overlapping instances fail closed before a held temporary write can be renamed',async()=>{
 const f=await fixture(),started=gate(),release=gate();const original=mutableFs.writeFile;let calls=0,first:Promise<unknown>|undefined;
 try{
  const {service,saved}=await seeded(f.target),otherStore=new DemoKpiStore(f.target);await otherStore.list(10,0);const other=new KpiService(otherStore);
  const before=await readFile(f.target,'utf8');
  mutableFs.writeFile=async(file,data,encoding)=>{
   if(resolve(file)!==resolve(f.target+'.tmp'))throw Error('UNEXPECTED_WRITE');
   calls++;if(calls>1)throw Object.assign(Error('SYNTHETIC_COLLISION'),{code:'EBUSY'});
   await original(file,data,encoding);started.release();await release.promise;
  };syncBuiltinESMExports();
  first=service.execute(actor,update(saved.revision));void first.catch(()=>{});await bounded(started.promise);
  await assert.rejects(other.execute(actor,{...update(saved.revision),requestId:'synthetic-overlap-02'}),uncertain);
  release.release();await assert.rejects(bounded(first),uncertain);
  assert.equal(calls,1);assert.equal(await readFile(f.target,'utf8'),before);
 }finally{release.release();if(first)await Promise.allSettled([first]);mutableFs.writeFile=original;syncBuiltinESMExports();await cleanup(f);}
});

test('overlap during an in-flight rename cannot return a false success',async()=>{
 const f=await fixture(),renamed=gate(),release=gate();const original=mutableFs.rename;let calls=0,first:Promise<unknown>|undefined;
 try{
  const {service,saved}=await seeded(f.target),otherStore=new DemoKpiStore(f.target);await otherStore.list(10,0);const other=new KpiService(otherStore);
  mutableFs.rename=async(from,to)=>{
   if(resolve(to)!==resolve(f.target))throw Error('UNEXPECTED_RENAME');
   calls++;if(calls>1)throw Object.assign(Error('SYNTHETIC_COLLISION'),{code:'EBUSY'});
   await original(from,to);renamed.release();await release.promise;
  };syncBuiltinESMExports();
  first=service.execute(actor,update(saved.revision));void first.catch(()=>{});await bounded(renamed.promise);
  await assert.rejects(other.execute(actor,{...update(saved.revision),requestId:'synthetic-overlap-03'}),uncertain);
  release.release();await assert.rejects(bounded(first),uncertain);
  const disk=JSON.parse(await readFile(f.target,'utf8'));
  assert.equal(calls,1);assert.equal(disk.rows[0].actual,42);
  assert.ok(disk.receipts[actor.id+':synthetic-update-01']);assert.equal(disk.audit.length,2);
 }finally{release.release();if(first)await Promise.allSettled([first]);mutableFs.rename=original;syncBuiltinESMExports();await cleanup(f);}
});

test('a no-op outcome cannot return a result after a competing transaction latches uncertainty',async()=>{
 const f=await fixture(),renamed=gate(),release=gate();const original=mutableFs.rename;let first:Promise<unknown>|undefined;
 try{
  const {service}=await seeded(f.target),otherStore=new DemoKpiStore(f.target);await otherStore.list(10,0);
  const other=new KpiService(otherStore),before=await readFile(f.target,'utf8');
  mutableFs.rename=async(from,to)=>{
   if(resolve(to)!==resolve(f.target))throw Error('UNEXPECTED_RENAME');
   await original(from,to);renamed.release();await release.promise;
  };syncBuiltinESMExports();
  first=service.outcome(actor,'synthetic-seed-01');void first.catch(()=>{});await bounded(renamed.promise);
  await assert.rejects(other.outcome(actor,'synthetic-seed-01'),uncertain);
  release.release();await assert.rejects(bounded(first),uncertain);assert.equal(await readFile(f.target,'utf8'),before);
 }finally{release.release();if(first)await Promise.allSettled([first]);mutableFs.rename=original;syncBuiltinESMExports();await cleanup(f);}
});

test('a relative demo path stays bound to its original location if the process changes directory',async()=>{
 const f=await fixture(),original=process.cwd(),nested=join(f.dir,'nested');
 await mkdir(nested);
 try{
  process.chdir(f.dir);const service=new KpiService(new DemoKpiStore('kpis.json'));
  process.chdir(nested);
  await service.execute(actor,{requestId:'relative-seed-01',command:{type:'save',rows:[row],expected:{10:null}}});
  assert.equal(JSON.parse(await readFile(f.target,'utf8')).rows[0].id,10);
 }finally{
  process.chdir(original);
  await cleanupNested(f,nested);await cleanup(f);
 }
});

test('HTTP reports an uncertain demo write and outcome without deleting its receipt',async()=>{
 const f=await fixture();let injection:ReturnType<typeof injectRename>|undefined;
 const store=new DemoKpiStore(f.target);let h:Awaited<ReturnType<typeof httpHarness>>|undefined;
 try{
  h=await httpHarness({kpis:store});
  const client=h.client();await client.login('pm');
  const seeded=await client.request('/api/kpi/commands','POST',{requestId:'http-seed-0001',command:{type:'save',rows:[row],expected:{10:null}}});
  assert.equal(seeded.status,200);
  const request={requestId:'http-update-0001',command:{type:'save',rows:[{...row,actual:42}],expected:{10:seeded.data[0].revision}}};
  injection=injectRename(f.target,'after');
  const write=await client.request('/api/kpi/commands','POST',request);
  assert.equal(write.status,503);assert.equal(write.data.error.code,'WRITE_UNCERTAIN');assert.equal(write.data.error.outcome,'unknown');
  const disk=await readFile(f.target,'utf8');
  const outcome=await client.request('/api/kpi/outcome?requestId='+request.requestId);
  assert.equal(outcome.status,503);assert.equal(outcome.data.error.code,'WRITE_UNCERTAIN');assert.equal(outcome.data.error.outcome,'unknown');
  assert.equal(await readFile(f.target,'utf8'),disk);assert.ok(JSON.parse(disk).receipts['pm:'+request.requestId]);
 }finally{injection?.restore();if(h)await h.close();await cleanup(f);}
});

for(const when of ['before','after'] as const)test(`workspace FileStore replays the same request after a ${when}-effect rename error`,async()=>{
 const f=await fixture();let injection:ReturnType<typeof injectRename>|undefined;
 try{
  const repo=new Repository(new FileStore(f.target,workspaceFixture));await repo.read();
  const command=envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Synthetic saved title'}},'synthetic-file-retry-01');
  injection=injectRename(f.target,when);
  await assert.rejects(repo.transact(state=>applyCommand(state,'alice',command,NOW)),(error:unknown)=>(error as {code?:string}).code==='EPERM');
  const afterError=JSON.parse(await readFile(f.target,'utf8'));
  assert.equal(afterError.tasks[0].title,when==='after'?'Synthetic saved title':'Sample task');
  assert.equal(afterError.activity.filter((event:{requestId:string})=>event.requestId===command.requestId).length,when==='after'?1:0);
  const result=await repo.transact(state=>applyCommand(state,'alice',command,NOW));
  assert.equal(result.id,'task1');assert.equal(result.version,2);
  const afterReplay=JSON.parse(await readFile(f.target,'utf8'));
  assert.equal(afterReplay.tasks[0].title,'Synthetic saved title');
  assert.equal(afterReplay.activity.filter((event:{requestId:string})=>event.requestId===command.requestId).length,1);
  assert.equal(injection.calls(),when==='after'?1:2);
 }finally{injection?.restore();await cleanup(f);}
});
