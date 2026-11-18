import test from 'node:test';
import assert from 'node:assert/strict';
import {DemoKpiStore,type KpiRow} from '../server/kpi-store.ts';
import type {KpiTransaction} from '../server/kpi-protocol.ts';
import {DomainError} from '../src/domain/validation.ts';
import {mkdtemp,realpath,lstat,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,sep} from 'node:path';

// Synthetic memory/file diagnostics only; no database, socket or Production data.
const row={id:91,name:'Synthetic',owner:'Owner',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',
 workstream_id:null,target:1,actual:0} as KpiRow;
const settle=<T>(promise:Promise<T>)=>promise.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
function contains(root:unknown,target:unknown):boolean{
 const seen=new Set<unknown>();
 function visit(value:unknown):boolean{
  if(value===target)return true;
  if(value===null||(typeof value!=='object'&&typeof value!=='function')||seen.has(value))return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key=>{
   const descriptor=Object.getOwnPropertyDescriptor(value,key);return !!descriptor&&'value' in descriptor&&visit(descriptor.value);
  });
 }
 return visit(root);
}
async function removeSyntheticFile(dir:string,file:string):Promise<void>{
 for(const target of [file,file+'.tmp']){
  try{
   const stat=await lstat(target);if(!stat.isFile()||stat.isSymbolicLink()||dirname(await realpath(target))!==dir)throw Error('Unexpected synthetic file');
   await unlink(target);
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 }
 await rmdir(dir);
}
async function withSyntheticFile<T>(work:(file:string)=>Promise<T>):Promise<T>{
 const root=await realpath(tmpdir()),created=await mkdtemp(join(root,'smartkpi-demo-scope-')),dir=await realpath(created);
 const rel=relative(root,dir);
 if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)||!basename(dir).startsWith('smartkpi-demo-scope-'))throw Error('Unexpected synthetic fixture path');
 const file=join(dir,'store.json');
 try{return await work(file);}finally{await removeSyntheticFile(dir,file);}
}

for(const scope of ['root','child'] as const){
 test(`demo ${scope} cannot commit while a write is held`,async()=>{
  const entered=deferred(),gate=deferred();
  class HeldStore extends DemoKpiStore {
   override async teams(){entered.resolve();await gate.promise;return super.teams();}
  }
  const store=new HeldStore();let late:Promise<unknown>|undefined;
  const result=await settle(store.transaction(async tx=>{
   const body=async()=>{late=settle(tx.put([row]));await entered.promise;return 1;};
   return scope==='child'?tx.withSavepoint(body):body();
  }));
  gate.resolve();assert.ok(late);const lateResult=await late as {ok:boolean};
  const visible=(await store.list(10,0)).map(value=>value.id);
  assert.deepEqual({transactionOk:result.ok,lateOk:lateResult.ok,visible},
   {transactionOk:false,lateOk:false,visible:[]});
 });
}

test('an escaped demo transaction cannot append audit after commit',async()=>{
 const store=new DemoKpiStore();let escaped:KpiTransaction|undefined;
 await store.transaction(async tx=>{escaped=tx;return 1;});
 assert.ok(escaped);const result=await settle(escaped.audit({id:'late-audit'}));
 const events=await store.transaction(tx=>tx.events(10,0));
 assert.deepEqual({lateOk:result.ok,eventIds:events.map(event=>event.id)},
  {lateOk:false,eventIds:[]});
});

test('an uncloneable transaction result cannot commit an audit event',async()=>{
 const store=new DemoKpiStore();
 const result=await settle(store.transaction(async tx=>{await tx.audit({id:'uncloneable-result'});return ()=>{};}));
 const events=await store.transaction(tx=>tx.events(10,0));
 assert.deepEqual({transactionOk:result.ok,eventIds:events.map(value=>value.id)},
  {transactionOk:false,eventIds:[]});
});

test('a caught input clone failure cannot commit a row',async()=>{
 const store=new DemoKpiStore();let reads=0;
 const nested=Object.defineProperty({},'value',{enumerable:true,get(){reads++;if(reads===1)throw Error('synthetic clone error');return 'later';}});
 const bad={...row,smart:nested};
 const putOk=await store.transaction(async tx=>(await settle(tx.put([bad]))).ok);
 assert.deepEqual({putOk,visible:(await store.list(10,0)).map(value=>value.id)},{putOk:false,visible:[]});
});

test('mutating an input after put cannot change the staged row',async()=>{
 const store=new DemoKpiStore(),nested={value:'before'},input={...row,smart:nested};
 const saved=await store.transaction(async tx=>{const result=await tx.put([input]);nested.value='after';return result;});
 const visible=await store.list(10,0);
 assert.equal((saved[0].smart as {value:string}).value,'before');
 assert.equal((visible[0].smart as {value:string}).value,'before');
});

test('mutating an input while put waits cannot change the submitted row',async()=>{
 const entered=deferred(),gate=deferred(),nested={value:'before'},input={...row,smart:nested};
 class HeldStore extends DemoKpiStore {
  override async teams(){entered.resolve();await gate.promise;return super.teams();}
 }
 const store=new HeldStore();
 const result=store.transaction(async tx=>{
  const pending=tx.put([input]);await entered.promise;nested.value='after';gate.resolve();return pending;
 });
 const saved=await result,visible=await store.list(10,0);
 assert.equal((saved[0].smart as {value:string}).value,'before');
 assert.equal((visible[0].smart as {value:string}).value,'before');
});

test('receipt IDs that resemble object prototypes remain own durable entries',async()=>{
 const store=new DemoKpiStore();
 const receipt=await store.transaction(async tx=>{await tx.writeReceipt('__proto__',{result:'synthetic'});return tx.receipt('__proto__');});
 assert.deepEqual(receipt,{result:'synthetic'});
 assert.deepEqual(await store.transaction(tx=>tx.receipt('__proto__')),{result:'synthetic'});
});

test('prototype-like receipt IDs survive a file-backed reopen',async()=>{
 await withSyntheticFile(async file=>{
  const store=new DemoKpiStore(file);
  await store.transaction(async tx=>{await tx.writeReceipt('__proto__',{result:'synthetic'});return 1;});
  assert.deepEqual(await new DemoKpiStore(file).transaction(tx=>tx.receipt('__proto__')),{result:'synthetic'});
 });
});

test('a business-shaped throw cannot mask a scope poisoned by pending work',async()=>{
 const entered=deferred(),gate=deferred(),business=new DomainError('VALIDATION','synthetic business',400);
 class HeldStore extends DemoKpiStore {
  override async teams(){entered.resolve();await gate.promise;return super.teams();}
 }
 const store=new HeldStore();let late:Promise<unknown>|undefined;
 const result=await settle(store.transaction(async tx=>{late=settle(tx.put([row]));await entered.promise;throw business;}));
 gate.resolve();assert.ok(late);await late;
 assert.equal(result.ok,false);
 if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(contains(result.error,business));}
 assert.deepEqual(await store.list(10,0),[]);
});

test('an abandoned Demo operation has an observed rejection and does not commit',async()=>{
 const entered=deferred(),gate=deferred(),unhandled:unknown[]=[];
 class HeldStore extends DemoKpiStore {
  override async teams(){entered.resolve();await gate.promise;return super.teams();}
 }
 const listener=(reason:unknown)=>{unhandled.push(reason);};process.on('unhandledRejection',listener);
 try{
  const store=new HeldStore();
  const result=await settle(store.transaction(async tx=>{void tx.put([row]);await entered.promise;return 1;}));
  gate.resolve();await new Promise<void>(resolve=>setImmediate(resolve));await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(result.ok,false);assert.deepEqual(unhandled,[]);assert.deepEqual(await store.list(10,0),[]);
 }finally{gate.resolve();process.removeListener('unhandledRejection',listener);}
});

test('ordinary savepoint business rejection rolls back and permits a receipt',async()=>{
 const store=new DemoKpiStore(),business=new DomainError('VALIDATION','synthetic',400);
 const result=await store.transaction(async tx=>{
  const rejected=await tx.withSavepoint(async()=>{
   await assert.rejects(tx.withSavepoint(async()=>1),{message:'Nested KPI savepoints are not supported.'});
   await tx.audit({id:'partial'});throw business;
  });
  assert.equal(rejected.ok,false);if(!rejected.ok)assert.equal(rejected.error,business);
  await tx.writeReceipt('rejection',{code:'VALIDATION'});return tx.receipt('rejection');
 });
 assert.deepEqual(result,{code:'VALIDATION'});assert.deepEqual(await store.transaction(tx=>tx.events(10,0)),[]);
});

test('reentrant input getters cannot commit after poisoning a Demo scope',async()=>{
 const store=new DemoKpiStore();
 const result=await settle(store.transaction(async tx=>{
  const smart=Object.defineProperty({},'value',{enumerable:true,get(){void tx.audit({id:'reentrant'}).catch(()=>{});return 'synthetic';}});
  return tx.put([{...row,smart}]);
 }));
 assert.equal(result.ok,false);if(!result.ok)assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');
 assert.deepEqual(await store.list(10,0),[]);assert.deepEqual(await store.transaction(tx=>tx.events(10,0)),[]);
});

test('an expired demo child scope cannot write while its parent is open',async()=>{
 const store=new DemoKpiStore(),gate=deferred();let late:Promise<unknown>|undefined;
 const result=await settle(store.transaction(async tx=>{
  const child=await tx.withSavepoint(async()=>{
   late=settle((async()=>{await gate.promise;await tx.audit({id:'late-child'});})());return 1;
  });
  assert.equal(child.ok,true);gate.resolve();assert.ok(late);
  const lateResult=await late as {ok:boolean};
  assert.equal(lateResult.ok,false);
  await tx.writeReceipt('normal',{ok:true});
 }));
 const events=await store.transaction(tx=>tx.events(10,0));
 assert.deepEqual({transactionOk:result.ok,eventIds:events.map(value=>value.id)},{transactionOk:true,eventIds:[]});
});

test('overlapping demo writes cannot commit partial state',async()=>{
 const entered=deferred(),gate=deferred();
 class HeldStore extends DemoKpiStore {
  override async teams(){entered.resolve();await gate.promise;return super.teams();}
 }
 const store=new HeldStore();let pending:Promise<unknown>|undefined,second:{ok:boolean}|undefined;
 const result=await settle(store.transaction(async tx=>{
  pending=settle(tx.put([row]));await entered.promise;
  second=await settle(tx.audit({id:'overlap'}));return 1;
 }));
 gate.resolve();assert.ok(pending);await pending;
 const events=await store.transaction(tx=>tx.events(10,0));
 assert.deepEqual({transactionOk:result.ok,secondOk:second?.ok,visible:(await store.list(10,0)).map(value=>value.id),eventIds:events.map(value=>value.id)},
  {transactionOk:false,secondOk:false,visible:[],eventIds:[]});
});

test('a held demo write cannot diverge from its file snapshot',async()=>{
 const entered=deferred(),gate=deferred();
 class HeldStore extends DemoKpiStore {
  override async teams(){entered.resolve();await gate.promise;return super.teams();}
 }
 await withSyntheticFile(async file=>{
  const store=new HeldStore(file);let late:Promise<unknown>|undefined;
  const result=await settle(store.transaction(async tx=>{late=settle(tx.put([row]));await entered.promise;return 1;}));
  gate.resolve();assert.ok(late);await late;
  const memory=(await store.list(10,0)).map(value=>value.id),reopened=(await new DemoKpiStore(file).list(10,0)).map(value=>value.id);
  assert.deepEqual({transactionOk:result.ok,memory,reopened},{transactionOk:false,memory:[],reopened:[]});
 });
});

test('file-backed Demo rejects non-JSON state before it can diverge',async()=>{
 await withSyntheticFile(async file=>{
  const store=new DemoKpiStore(file);
  await store.transaction(async tx=>{await tx.writeDocument('fixture','value',{value:null});return 1;});
  for(const value of [NaN,Infinity,undefined,new Date('2020-01-01T00:00:00.000Z'),new Map([['x',1]]),1n]){
   const result=await settle(store.transaction(async tx=>{await tx.writeDocument('fixture','value',{value});return 1;}));
   const memory=await store.transaction(tx=>tx.document('fixture','value'));
   const reopened=await new DemoKpiStore(file).transaction(tx=>tx.document('fixture','value'));
   assert.deepEqual({transactionOk:result.ok,memory,reopened},
    {transactionOk:false,memory:{value:null},reopened:{value:null}});
  }
  await store.transaction(async tx=>{await tx.writeDocument('fixture','value',{value:2});return 1;});
  assert.deepEqual(await new DemoKpiStore(file).transaction(tx=>tx.document('fixture','value')),{value:2});
 });
});
