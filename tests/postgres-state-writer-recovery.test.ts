import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {postgresTransaction} from '../server/postgres-failed-transaction.ts';
import type {PoolClient} from 'pg';

const scope='synthetic-workspace';
const url='postgres://postgres.synthetic:synthetic@aws-0-us-east-1.pooler.supabase.com:6543/postgres';
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
function deferred<T=void>(){
 let resolve!:(value:T)=>void;
 let reject!:(error:unknown)=>void;
 const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}
const settle=(promise:Promise<unknown>)=>promise.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
function contains(root:unknown,target:unknown):boolean{
 const seen=new Set<unknown>();
 function visit(value:unknown):boolean{
  if(value===target)return true;
  if(value===null||(typeof value!=='object'&&typeof value!=='function')||seen.has(value))return false;
  seen.add(value);
  for(const key of Object.getOwnPropertyNames(value)){
   const d=Object.getOwnPropertyDescriptor(value,key);
   if(d&&'value' in d&&visit(d.value))return true;
  }
  return false;
 }
 return visit(root);
}

type Options={lock?:boolean;commitTag?:string;commitError?:boolean;holdCommit?:boolean;rollbackError?:boolean;holdRollback?:boolean;socketOnCommit?:boolean;socketOnRelease?:boolean;throwRelease?:boolean};
type StoreInternals={pool:unknown;active:FakeClient|null};
class FakePool {
 options:Options;
 store!:StoreInternals;
 clients:FakeClient[]=[];
 acquisitions:FakeClient[]=[];
 idle:FakeClient|null=null;
 current:FakeClient|null=null;
 waiters:Array<(client:FakeClient)=>void>=[];
 commitEntered=deferred();
 commitGate=deferred();
 rollbackEntered=deferred();
 rollbackGate=deferred();
 rollbackFinished=deferred();
 original=new Error('synthetic work failure');
 sqlError=new Error('synthetic SQL failure');
 commitError=new Error('synthetic COMMIT failure');
 rollbackError=new Error('synthetic ROLLBACK failure');
 socketError=new Error('synthetic socket failure');
 releaseError=new Error('synthetic release failure');
 constructor(options:Options={}){this.options=options;}
 connect():Promise<FakeClient>{return new Promise(resolve=>{this.waiters.push(resolve);this.pulse();});}
 pulse(){
  if(!this.waiters.length)return;
  let client=this.idle;
  if(client)this.idle=null;
  else if(!this.current){client=new FakeClient(this,this.clients.length===0);this.clients.push(client);this.current=client;}
  if(!client)return;
  client.checkedOut=true;
  this.acquisitions.push(client);
  this.waiters.shift()!(client);
 }
 release(client:FakeClient,discard:unknown){
  assert.equal(client.checkedOut,true,'client must be released at most once');
  client.checkedOut=false;
  if(discard){if(this.current===client)this.current=null;}
  else this.idle=client;
  this.pulse();
 }
}
class FakeClient extends EventEmitter {
 pool:FakePool;
 first:boolean;
 checkedOut=false;
 aborted=false;
 commands:string[]=[];
 params:unknown[][]=[];
 tags:string[]=[];
 releaseArgs:unknown[]=[];
 activeAtRelease:unknown[]=[];
 listenersAtBegin=0;
 socketListeners=0;
 constructor(pool:FakePool,first:boolean){super();this.pool=pool;this.first=first;}
 socketFault(){
  const count=this.listenerCount('error');
  this.socketListeners=count;
  const guard=()=>{};
  if(!count)this.on('error',guard);
  try{this.emit('error',this.pool.socketError);}finally{if(!count)this.removeListener('error',guard);}
  return count;
 }
 async query(sql:string,params:unknown[]=[]){
  const text=sql.trim().toLowerCase();
  this.commands.push(text);this.params.push(params);
  if(text==='begin')this.listenersAtBegin=this.listenerCount('error');
  if(text==='select synthetic_failure'){
   this.aborted=true;
   throw this.pool.sqlError;
  }
  if(text==='commit'){
   if(this.first&&this.pool.options.holdCommit){this.pool.commitEntered.resolve();await this.pool.commitGate.promise;}
   if(this.first&&this.pool.options.commitError)throw this.pool.commitError;
   const tag=this.aborted?'ROLLBACK':this.first&&(this.pool.options.commitTag!==undefined)?this.pool.options.commitTag:'COMMIT';
   this.tags.push(tag);
   if(this.first&&this.pool.options.socketOnCommit)this.socketFault();
   return {command:tag,rows:[],rowCount:null};
  }
  if(text==='rollback'){
   if(this.first&&this.pool.options.holdRollback){
    this.pool.rollbackEntered.resolve();
    try{await this.pool.rollbackGate.promise;}finally{this.pool.rollbackFinished.resolve();}
   }
   if(this.first&&this.pool.options.rollbackError)throw this.pool.rollbackError;
   this.tags.push('ROLLBACK');
   return {command:'ROLLBACK',rows:[],rowCount:null};
  }
  if(text.includes('pg_try_advisory_xact_lock'))return {command:'SELECT',rows:[{acquired:!this.first||this.pool.options.lock!==false}],rowCount:1};
  if(text.includes('request_receipts'))return {command:'SELECT',rows:[],rowCount:0};
  const tag=text.startsWith('select')?'SELECT':text.startsWith('set')?'SET':'BEGIN';
  this.tags.push(tag);
  return {command:tag,rows:[],rowCount:tag==='SELECT'?0:null};
 }
 release(discard?:unknown){
  this.releaseArgs.push(discard);
  this.activeAtRelease.push(this.pool.store.active);
  if(this.first&&this.pool.options.socketOnRelease)this.socketFault();
  if(this.first&&this.pool.options.throwRelease)throw this.pool.releaseError;
  this.pool.release(this,discard);
 }
}
function fixture(options:Options={}){
 const store=new PostgresStateStore(url,scope);
 const pool=new FakePool(options);
 const internal=store as unknown as StoreInternals;
 pool.store=internal;
 internal.pool=pool;
 return {store,pool,active:()=>internal.active};
}
function failure(result:Awaited<ReturnType<typeof settle>>):Error & {outcome?:unknown;code?:unknown}{
 assert.equal(result.ok,false,'transaction must not report success');
 if(result.ok)throw new Error('expected failure');
 assert.ok(result.error instanceof Error);
 return result.error;
}
function releasedSafely(client:FakeClient){
 assert.equal(client.releaseArgs.length,1);
 assert.equal(client.activeAtRelease[0],null,'active must be cleared before pool handoff');
}
function discarded(client:FakeClient){releasedSafely(client);assert.ok(client.releaseArgs[0],'suspect client must be discarded');}

for(const workFails of [false,true]){
 for(const throwRelease of [false,true]){
  test(`throwing cleanup hook retains outcome and diagnostics: workFails=${workFails}, throwRelease=${throwRelease}`,{timeout:2000},async()=>{
   const {pool}=fixture({throwRelease});
   const client=await pool.connect();
   const hookError=new Error('synthetic hook failure');
   const hookObservations:Array<{commands:string[];tags:string[];releases:number}>=[];
   const error=failure(await settle(postgresTransaction(client as unknown as PoolClient,async()=>{
    await client.query('begin');
    if(workFails)throw pool.original;
    return 42;
   },()=>{
    hookObservations.push({commands:[...client.commands],tags:[...client.tags],releases:client.releaseArgs.length});
    throw hookError;
   })));
   assert.equal(error.outcome,workFails?'rejected':'committed');
   assert.ok(contains(error,hookError));
   if(workFails)assert.ok(contains(error,pool.original));
   if(throwRelease)assert.ok(contains(error,pool.releaseError));
   assert.deepEqual(hookObservations,[{commands:['begin',workFails?'rollback':'commit'],tags:['BEGIN',workFails?'ROLLBACK':'COMMIT'],releases:0}]);
   discarded(client);
   assert.ok(client.releaseArgs[0] instanceof Error);
  });
 }
}

test('socket failure after acknowledged rollback retains rejected outcome',{timeout:2000},async()=>{
 const {store,pool,active}=fixture({socketOnRelease:true});
 const error=failure(await settle(store.withWriter(async()=>{throw pool.original;})));
 const first=pool.acquisitions[0];
 assert.ok(first.tags.includes('ROLLBACK'));
 assert.equal(error.outcome,'rejected');
 assert.ok(contains(error,pool.original));
 assert.ok(contains(error,pool.socketError));
 discarded(first);
 assert.equal(active(),null);
});

test('writer retains active through COMMIT and clears it before immediate handoff',{timeout:2000},async()=>{
 const {store,pool,active}=fixture({holdCommit:true});
 const result=settle(store.withWriter(async()=>{
  assert.equal(active(),pool.acquisitions[0]);
  assert.equal(await store.receipt('synthetic-actor','synthetic-request'),null);
  return 42;
 }));
 let done=false;void result.then(()=>{done=true;});
 const secondReady=deferred(),secondGate=deferred();
 let second:ReturnType<typeof settle>|undefined;
 try{
  await pool.commitEntered.promise;
  const first=pool.acquisitions[0];
  assert.equal(active(),first);
  assert.equal(first.releaseArgs.length,0);
  assert.equal(done,false);
  assert.ok(first.listenersAtBegin>0);
  assert.deepEqual(first.commands.slice(0,4),['begin',"set local lock_timeout='5s'","set local statement_timeout='20s'",'select pg_try_advisory_xact_lock(hashtextextended($1,0)) as acquired']);
  assert.deepEqual(first.params[3],['pm_workspace:'+scope]);
  second=settle(store.withWriter(async()=>{secondReady.resolve();await secondGate.promise;return 17;}));
  await turn();
  assert.equal(pool.acquisitions.length,1);
  pool.commitGate.resolve();
  const outcome=await result;
  assert.equal(outcome.ok,true);
  if(outcome.ok)assert.equal(outcome.value,42);
  assert.equal(first.tags.includes('COMMIT'),true);
  releasedSafely(first);
  await secondReady.promise;
  assert.equal(pool.acquisitions[1],first);
  assert.equal(active(),first,'preceding cleanup must not clear the new owner');
 }finally{pool.commitGate.resolve();secondGate.resolve();}
 if(second){const outcome=await second;assert.equal(outcome.ok,true);}
 assert.equal(active(),null);
});

test('caught SQL error and ROLLBACK COMMIT tag reject without claiming commit',{timeout:2000},async()=>{
 const {store,pool,active}=fixture();
 let simulatedWork:unknown;
 const outcome=await settle(store.withWriter(async()=>{
  try{await active()!.query('select synthetic_failure');}catch(error){assert.equal(error,pool.sqlError);}
  simulatedWork={value:42};
  return simulatedWork;
 }));
 const error=failure(outcome),first=pool.acquisitions[0];
 assert.deepEqual(simulatedWork,{value:42});
 assert.equal(error.outcome,'rejected');
 assert.match(error.message,/rollback/i);
 assert.equal(first.tags.includes('COMMIT'),false);
 discarded(first);
 assert.equal(active(),null);
 assert.equal(await store.withWriter(async()=>17),17);
 assert.notEqual(pool.acquisitions[1],first);
});

for(const options of [{commitError:true},{commitTag:'UNKNOWN'}] as Options[]){
 test(`unacknowledged COMMIT is uncertain and discards: ${JSON.stringify(options)}`,{timeout:2000},async()=>{
  const {store,pool,active}=fixture(options);
  const error=failure(await settle(store.withWriter(async()=>42)));
  const first=pool.acquisitions[0];
  assert.equal(error.outcome,'uncertain');
  if(options.commitError)assert.ok(contains(error,pool.commitError));
  discarded(first);assert.equal(active(),null);
  assert.equal(await store.withWriter(async()=>17),17);
  assert.notEqual(pool.acquisitions[1],first);
 });
}

test('checked-out socket error is observed and cannot return success or reuse',{timeout:2000},async()=>{
 const {store,pool,active}=fixture();
 const ready=deferred(),gate=deferred();
 const result=settle(store.withWriter(async()=>{ready.resolve();await gate.promise;return 42;}));
 let listeners:number;
 try{await ready.promise;listeners=pool.acquisitions[0].socketFault();}finally{gate.resolve();}
 const error=failure(await result),first=pool.acquisitions[0];
 assert.ok(listeners>0);assert.ok(contains(error,pool.socketError));
 discarded(first);assert.equal(active(),null);
 assert.equal(await store.withWriter(async()=>17),17);
 assert.notEqual(pool.acquisitions[1],first);
});

for(const options of [{socketOnCommit:true},{socketOnRelease:true},{throwRelease:true},{socketOnRelease:true,throwRelease:true}] as Options[]){
 test(`acknowledged COMMIT followed by client failure remains committed: ${JSON.stringify(options)}`,{timeout:2000},async()=>{
  const {store,pool,active}=fixture(options);
  const error=failure(await settle(store.withWriter(async()=>42)));
  const first=pool.acquisitions[0];
  assert.equal(error.outcome,'committed');
  assert.ok(first.tags.includes('COMMIT'));
  assert.equal(first.commands.includes('rollback'),false);
  releasedSafely(first);assert.equal(active(),null);
  if(options.socketOnCommit||options.socketOnRelease){assert.ok(first.socketListeners>0);assert.ok(contains(error,pool.socketError));}
  if(options.socketOnCommit)assert.ok(first.releaseArgs[0]);
  if(options.throwRelease)assert.ok(contains(error,pool.releaseError));
 });
}

test('work and rollback failures retain both diagnostics and discard',{timeout:2000},async()=>{
 const {store,pool,active}=fixture({rollbackError:true});
 const error=failure(await settle(store.withWriter(async()=>{throw pool.original;})));
 assert.ok(contains(error,pool.original));assert.ok(contains(error,pool.rollbackError));
 discarded(pool.acquisitions[0]);assert.equal(active(),null);
 assert.equal(await store.withWriter(async()=>17),17);
 assert.notEqual(pool.acquisitions[1],pool.acquisitions[0]);
});

test('lock refusal preserves WRITER_BUSY after successful rollback',{timeout:2000},async()=>{
 const {store,pool,active}=fixture({lock:false});
 let called=false;
 const error=failure(await settle(store.withWriter(async()=>{called=true;return 42;})));
 assert.equal(called,false);
 assert.equal(error.code,'WRITER_BUSY');
 assert.ok(pool.acquisitions[0].commands.includes('rollback'));
 assert.equal(pool.acquisitions[0].commands.includes('commit'),false);
 releasedSafely(pool.acquisitions[0]);assert.equal(active(),null);
});

test('rollback deadline observes late rejection without clearing the subsequent owner',{timeout:2000},async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {store,pool,active}=fixture({holdRollback:true});
 const unhandled:unknown[]=[];
 const onUnhandled=(error:unknown)=>{unhandled.push(error);};
 process.on('unhandledRejection',onUnhandled);
 const result=settle(store.withWriter(async()=>{throw pool.original;}));
 let done=false;void result.then(()=>{done=true;});
 const nextReady=deferred(),nextGate=deferred();
 let next:ReturnType<typeof settle>|undefined;
 try{
  await pool.rollbackEntered.promise;
  const first=pool.acquisitions[0];
  assert.equal(active(),first);assert.equal(first.releaseArgs.length,0);
  next=settle(store.withWriter(async()=>{nextReady.resolve();await nextGate.promise;return 17;}));
  t.mock.timers.tick(4999);await turn();
  assert.equal(done,false);assert.equal(pool.acquisitions.length,1);
  t.mock.timers.tick(1);await turn();
  assert.equal(done,true,'rollback must have a bounded deadline');
  const error=failure(await result);
  assert.ok(contains(error,pool.original));
  discarded(first);
  await nextReady.promise;
  const owner=pool.acquisitions[1];
  assert.notEqual(owner,first);assert.equal(active(),owner);
  pool.rollbackGate.reject(pool.rollbackError);
  await pool.rollbackFinished.promise;await turn();
  assert.deepEqual(unhandled,[]);
  assert.equal(first.releaseArgs.length,1);
  assert.equal(active(),owner,'late cleanup must not clear the subsequent owner');
 }finally{
  pool.rollbackGate.reject(pool.rollbackError);
  nextGate.resolve();
  await turn();
  process.removeListener('unhandledRejection',onUnhandled);
  t.mock.timers.reset();
 }
 if(next){const outcome=await next;assert.equal(outcome.ok,true);}
});
