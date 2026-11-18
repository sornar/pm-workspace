import test from 'node:test';
import assert from 'node:assert/strict';
import {lstat,mkdtemp,readFile,realpath,unlink,rmdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,sep} from 'node:path';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {digest,KpiService} from '../server/kpi-protocol.ts';

const actor={id:'synthetic-owner',name:'Synthetic',role:'PM'};
const row={id:41001,name:'Original',owner:'Synthetic',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:0,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}};
async function removeFixture(dir:string,file:string){
 for(const target of [file,file+'.tmp']){
  try{const stat=await lstat(target);if(!stat.isFile()||stat.isSymbolicLink()||dirname(await realpath(target))!==dir)throw Error('Unexpected synthetic file');await unlink(target);}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 }
 await rmdir(dir);
}
async function withFixture(work:(file:string)=>Promise<void>){
 const root=await realpath(tmpdir()),dir=await realpath(await mkdtemp(join(root,'smartkpi-negative-zero-'))),rel=relative(root,dir);
 if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)||!basename(dir).startsWith('smartkpi-negative-zero-'))throw Error('Unexpected synthetic fixture path');
 const file=join(dir,'store.json');
 try{await work(file);}finally{await removeFixture(dir,file);}
}

test('command and receipt bind to the same snapshot when caller mutates after validation',async()=>{
 const service=new KpiService(new DemoKpiStore());
 const input={requestId:'snapshot-race-001',command:{type:'save',rows:[structuredClone(row)],expected:{41001:null}}};
 const original=structuredClone(input);
 const saved=await service.execute(actor,input,()=>{input.command.rows[0].name='Changed after hashing';});
 const replay=await service.execute(actor,original);
 assert.equal(saved[0].name,'Original');
 assert.deepEqual(replay,saved);
});

test('queued commands retain the submitted values and actor identity',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store);
 let release!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{entered=resolve;});
 const held=store.transaction(async()=>{entered();await gate;return 0;});
 await ready;
 const principal={...actor},input={requestId:'snapshot-queued-01',command:{type:'save',rows:[structuredClone(row)],expected:{41001:null}}};
 const original=structuredClone(input),execution=service.execute(principal,input);
 input.command.rows[0].name='Queued change';principal.id='changed-owner';principal.name='Changed name';
 release();await held;
 const saved=await execution;
 assert.equal(saved[0].name,'Original');
 assert.deepEqual(await service.execute(actor,original),saved);
 const [event]=await service.read('audit');
 assert.equal(event.actorId,actor.id);assert.equal(event.actorName,actor.name);
});

test('a callback cannot change the authorization principal for a pending command',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store),member={id:'member',name:'Member',role:'Member',admin:false};
 await store.transaction(async tx=>{await tx.writeDocument('archive',String(row.id),{id:row.id,row,restored:false,expiresAt:'2099-01-01T00:00:00.000Z'});});
 const principal=structuredClone(member),input={requestId:'snapshot-actor-01',command:{type:'restore',id:row.id}};
 await assert.rejects(service.execute(principal,input,()=>{principal.admin=true;}),(error:unknown)=>(error as {code?:string}).code==='FORBIDDEN');
 assert.equal((await service.outcome(member,input.requestId)).status,'rejected');
 assert.deepEqual(await store.list(10,0),[]);
});

test('a command getter cannot change the previously captured authorization principal',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store),member={id:'getter-member',name:'Member',role:'Member',admin:false};
 const principal=structuredClone(member),command={type:'restore',id:row.id};
 Object.defineProperty(command,'synthetic',{enumerable:true,get(){principal.admin=true;return 'value';}});
 await assert.rejects(service.execute(principal,{requestId:'snapshot-getter-01',command}),(error:unknown)=>(error as {code?:string}).code==='FORBIDDEN');
 assert.equal((await service.outcome(member,'snapshot-getter-01')).status,'rejected');
});

test('JSON prototype-like keys preserve the established command hash and replay',async()=>{
 const service=new KpiService(new DemoKpiStore());
 const command=JSON.parse(JSON.stringify({type:'save',rows:[row],expected:{41001:null}})) as Record<string,unknown>;
 Object.defineProperty(command,'__proto__',{value:{synthetic:true},enumerable:true,writable:true,configurable:true});
 const input={requestId:'snapshot-proto-01',command},saved=await service.execute(actor,input);
 assert.equal((await service.outcome(actor,input.requestId)).commandHash,digest(command));
 assert.deepEqual(await service.execute(actor,structuredClone(input)),saved);
});

test('file-backed transactions preserve accepted negative zero as the JSON number zero',async()=>{
 await withFixture(async file=>{
  const store=new DemoKpiStore(file);
  await store.transaction(async tx=>{await tx.writeDocument('fixture','value',{value:-0});return 1;});
  const memory=await store.transaction(tx=>tx.document('fixture','value'));
  const reopened=await new DemoKpiStore(file).transaction(tx=>tx.document('fixture','value'));
  assert.equal(Object.is(memory?.value,-0),false);
  assert.deepEqual(memory,reopened);
  assert.equal(JSON.parse(await readFile(file,'utf8')).docs['fixture:value'].value,0);
 });
});

test('negative zero is consistent across staged documents, receipts, audit and results',async()=>{
 await withFixture(async file=>{
  const store=new DemoKpiStore(file);
  const result=await store.transaction(async tx=>{
   await tx.writeDocument('fixture','value',{value:-0});await tx.writeReceipt('receipt',{value:-0});await tx.audit({value:-0});
   return {doc:await tx.document('fixture','value'),receipt:await tx.receipt('receipt'),events:await tx.events(1,0)};
  });
  const reopened=new DemoKpiStore(file),again=await reopened.transaction(async tx=>({doc:await tx.document('fixture','value'),receipt:await tx.receipt('receipt'),events:await tx.events(1,0)}));
  assert.deepEqual(result,again);
  assert.equal(Object.is(result.doc?.value,-0),false);assert.equal(Object.is(result.receipt?.value,-0),false);assert.equal(Object.is(result.events[0].value,-0),false);
 });
});

test('existing valid JSON with negative zero remains usable after reopening',async()=>{
 await withFixture(async file=>{
  await writeFile(file,'{"rows":[],"docs":{"system:writes":{"readOnly":false},"fixture:value":{"value":-0}},"receipts":{},"audit":[]}','utf8');
  const store=new DemoKpiStore(file);
  const value=await store.transaction(tx=>tx.document('fixture','value'));
  assert.equal(value?.value,0);
  assert.deepEqual(await new DemoKpiStore(file).transaction(tx=>tx.document('fixture','value')),{value:0});
 });
});

test('negative zero in a saved row and receipt has the same result on replay and reopen',async()=>{
 await withFixture(async file=>{
  const store=new DemoKpiStore(file),service=new KpiService(store);
  const input={requestId:'snapshot-zero-001',command:{type:'save',rows:[{...row,actual:-0,smart:{nested:-0}}],expected:{41001:null}}};
  const saved=await service.execute(actor,input),replay=await service.execute(actor,structuredClone(input));
  const reopened=new DemoKpiStore(file),reopenedReplay=await new KpiService(reopened).execute(actor,structuredClone(input));
  assert.equal(Object.is(saved[0].actual,-0),false);
  assert.equal(Object.is(saved[0].smart.nested,-0),false);
  assert.deepEqual(replay,saved);assert.deepEqual(reopenedReplay,saved);
  assert.equal(Object.is((await reopened.list(1,0))[0].actual,-0),false);
 });
});
