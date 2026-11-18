import test from 'node:test';
import assert from 'node:assert/strict';
import type {Pool} from 'pg';
import {EventEmitter} from 'node:events';
import {inspect} from 'node:util';
import {postgresSavepoint} from '../server/period-savepoints.ts';
import {safeErrorCode} from '../server/observability.ts';
import {PostgresBauStore} from '../server/bau-postgres.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';

const scope='synthetic-workspace';
type Entry='read'|'readHistory'|'transact'|'transaction';
type Mode='normal'|'begin-fails'|'work-fails'|'commit-timeout'|'commit-rollback';
type SavepointTimeout='setup'|'release'|'rollback';

function deferred(){
 let resolve!:()=>void;
 const promise=new Promise<void>(r=>{resolve=r;});
 return {promise,resolve};
}

type Result={rows:Record<string,unknown>[];rowCount:number|null;command:string};
class SyntheticPool {
 readonly original=new Error('synthetic-original-secret');
 readonly rollbackError=new Error('synthetic-rollback-secret');
 readonly socketError=new Error('synthetic socket failure');
 readonly releaseError=new Error('synthetic release failure');
 faultOnCommit=false;
 faultOnRelease=false;
 missingCommitTag=false;
 readonly rollbackFinished=deferred();
 savepointTimeout:SavepointTimeout|undefined;
 savepointFinished=false;
 throwRelease=false;
 readonly entered=deferred();
 readonly gate=deferred();
 readonly acquisitions:SyntheticClient[]=[];
 idle:SyntheticClient|undefined;
 current:SyntheticClient|undefined;
 waiters:Array<(client:SyntheticClient)=>void>=[];
 readonly mode:Mode;
 readonly failRollback:boolean;
 constructor(mode:Mode,failRollback=false){this.mode=mode;this.failRollback=failRollback;}
 connect():Promise<SyntheticClient>{
  return new Promise(resolve=>{
   this.waiters.push(resolve);
   this.pulse();
  });
 }
 pulse(){
  if(!this.waiters.length)return;
  let client=this.idle;
  if(client)this.idle=undefined;
  else if(!this.current){
   client=new SyntheticClient(this,this.acquisitions.length===0);
   this.current=client;
  }
  if(!client)return;
  client.checkedOut=true;
  this.acquisitions.push(client);
  this.waiters.shift()!(client);
 }
 release(client:SyntheticClient,error?:unknown){
  if(!client.checkedOut)throw new Error('double release');
  client.checkedOut=false;
  if(error){
   if(this.current===client)this.current=undefined;
  }else this.idle=client;
  this.pulse();
 }
}

class SyntheticClient extends EventEmitter {
 checkedOut=false;
 state:'idle'|'transaction'|'failed'|'unknown'='idle';
 releaseCalls=0;
 readonly releaseArguments:unknown[]=[];
 socketListeners=0;
 readonly commands:string[]=[];
 readonly issued:string[]=[];
 readonly started:string[]=[];
 socketFailure:Error|undefined;
 private tail:Promise<void>=Promise.resolve();
 readonly pool:SyntheticPool;
 readonly first:boolean;
 constructor(pool:SyntheticPool,first:boolean){super();this.pool=pool;this.first=first;}
 release(error?:unknown){
  this.releaseCalls++;
  this.releaseArguments.push(error);
  if(this.first&&this.pool.faultOnRelease)this.socketListeners=this.socketFault();
  if(this.pool.throwRelease){
   if(!this.checkedOut)throw new Error('double release');
   this.checkedOut=false;
   throw this.pool.releaseError;
  }
  // Model eviction on a release-time socket fault; real pg-pool has additional races.
  this.pool.release(this,error||this.socketFailure);
 }
 socketFault():number{
  this.socketFailure=this.pool.socketError;
  this.state='unknown';
  const listeners=this.listenerCount('error');
  // Guard only the missing-listener case so it fails an assertion, not the process.
  const guard=()=>{};
  if(!listeners)this.on('error',guard);
  try{this.emit('error',this.socketFailure);}finally{if(!listeners)this.removeListener('error',guard);}
  return listeners;
 }
 query(sql:string):Promise<Result>{
  const command=sql.trim().toLowerCase();
  this.issued.push(command);
  const kind=command.startsWith('begin')?'begin':command==='commit'?'commit':command==='rollback'?'rollback':'other';
  let resolve!:(value:Result)=>void;
  let reject!:(error:unknown)=>void;
  const result=new Promise<Result>((yes,no)=>{resolve=yes;reject=no;});
  // A timed-out active query still occupies the wire. Later queries wait for it.
  this.tail=this.tail.then(async()=>{
   this.started.push(command);
   if(this.socketFailure){reject(this.socketFailure);return;}
   const timeoutCommand=this.pool.savepointTimeout==='setup'?'savepoint period_command_work'
    :this.pool.savepointTimeout==='release'?'release savepoint period_command_work'
    :this.pool.savepointTimeout==='rollback'?'rollback to savepoint period_command_work'
    :undefined;
   if(this.first&&command===timeoutCommand){
    reject(this.pool.original);
    this.pool.entered.resolve();
    await this.pool.gate.promise;
    this.pool.savepointFinished=true;
    // The fake server completes successfully after the client-side timeout.
   }
   if(this.first&&kind==='begin'&&this.pool.mode==='begin-fails'){
    this.state='unknown';reject(this.pool.original);return;
   }
   if(kind==='begin')this.state='transaction';
   if(this.first&&command==='select synthetic_failure'&&this.pool.mode==='commit-rollback'){
    this.state='failed';reject(this.pool.original);return;
   }
   if(this.first&&kind==='commit'&&this.pool.mode==='commit-timeout'){
    this.state='unknown';
    reject(this.pool.original);
    this.pool.entered.resolve();
    await this.pool.gate.promise;
    // The server outcome is deliberately unspecified, even after the wire unblocks.
    return;
   }
   if(kind==='rollback'){
    if(this.first&&this.pool.failRollback){
     this.pool.entered.resolve();
     await this.pool.gate.promise;
     this.state='unknown';
     reject(this.pool.rollbackError);
     this.pool.rollbackFinished.resolve();
     return;
    }
    this.state='idle';
   }
   let tag=command.split(/\s+/)[0].toUpperCase();
   if(command.startsWith('rollback to savepoint')){
    this.state='transaction';
    tag='ROLLBACK';
   }
   if(kind==='commit'){
    tag=this.state==='failed'?'ROLLBACK':'COMMIT';
    this.state='idle';
   }
   const rows=command.startsWith('select count(')?[{total:0}]:[];
   this.commands.push(tag);
   if(this.first&&kind==='commit'&&tag==='COMMIT'&&this.pool.faultOnCommit){
    this.socketListeners=this.socketFault();
   }
   if(this.first&&kind==='commit'&&this.pool.missingCommitTag)tag='';
   resolve({rows,rowCount:tag==='SELECT'?rows.length:null,command:tag});
  });
  return result;
 }
}

function invoke(pool:SyntheticPool,entry:Entry,work:()=>Promise<unknown>):Promise<unknown>{
 const pgPool=pool as unknown as Pool;
 if(entry==='transaction')return new PostgresKpiPeriodStore(pgPool,scope).transaction(scope,work);
 const store=new PostgresBauStore(pgPool,scope);
 // Isolate transaction lifecycle from unrelated PM-state decoding and fixtures.
 (store as unknown as {load:()=>Promise<unknown>}).load=async()=>({
  state:{activity:[]},ledger:{schedules:{},overrides:{},occurrences:{},receipts:{}}
 });
 if(entry==='read')return store.read(work);
 if(entry==='readHistory')return store.readHistory('synthetic-schedule',{limit:10,offset:0},work);
 return store.transact(work);
}

function contains(root:unknown,target:unknown):boolean{
 const seen=new Set<unknown>();
 function visit(value:unknown):boolean{
  if(value===target)return true;
  if((typeof value!=='object'&&typeof value!=='function')||value===null||seen.has(value))return false;
  seen.add(value);
  for(const name of Object.getOwnPropertyNames(value)){
   const descriptor=Object.getOwnPropertyDescriptor(value,name);
   if(descriptor&&'value' in descriptor&&visit(descriptor.value))return true;
  }
  return false;
 }
 return visit(root);
}
const settle=(p:Promise<unknown>)=>p.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
const entries:Entry[]=['read','readHistory','transact','transaction'];

test('rollback deadline releases once and handles a late rejection',{timeout:2000},async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const pool=new SyntheticPool('work-fails',true);
 const unhandled:unknown[]=[];
 const onUnhandled=(error:unknown)=>{unhandled.push(error);};
 process.on('unhandledRejection',onUnhandled);
 const result=settle(invoke(pool,'transaction',async()=>{throw pool.original;}));
 let settled=false;
 void result.then(()=>{settled=true;});
 try{
  await pool.entered.promise;
  const first=pool.acquisitions[0];
  const next=settle(invoke(pool,'transaction',async()=>17));
  t.mock.timers.tick(4999);
  await turn();
  assert.equal(settled,false);
  assert.equal(first.releaseCalls,0);
  t.mock.timers.tick(1);
  const failure=await result;
  assert.equal(failure.ok,false);
  if(!failure.ok)assert.ok(contains(failure.error,pool.original));
  assert.equal(first.releaseCalls,1);
  const second=await next;
  assert.equal(second.ok,true);
  if(second.ok)assert.equal(second.value,17);
  assert.notEqual(pool.acquisitions[1],first);
  pool.gate.resolve();
  await pool.rollbackFinished.promise;
  await turn();
  assert.deepEqual(unhandled,[]);
  assert.equal(first.releaseCalls,1);
 }finally{
  pool.gate.resolve();
  await turn();
  process.removeListener('unhandledRejection',onUnhandled);
  t.mock.timers.reset();
 }
});

test('savepoint recovery restores the transaction and allows COMMIT',{timeout:2000},async()=>{
 const pool=new SyntheticPool('commit-rollback');
 const result=await new PostgresKpiPeriodStore(pool as unknown as Pool,scope).transaction(scope,async tx=>{
  const recovered=await tx.withSavepoint(async()=>pool.acquisitions[0].query('select synthetic_failure'));
  assert.equal(recovered.ok,false);
  if(!recovered.ok)assert.equal(recovered.error,pool.original);
  return 17;
 });
 assert.equal(result,17);
 assert.deepEqual(pool.acquisitions[0].commands.slice(-4),['SAVEPOINT','ROLLBACK','RELEASE','COMMIT']);
});

test('savepoint cleanup failure preserves both errors without a success result',{timeout:2000},async()=>{
 const workError=new Error('synthetic savepoint work');
 const cleanupError=new Error('synthetic savepoint rollback');
 const commands:string[]=[];
 const savepoint=postgresSavepoint(async sql=>{
  commands.push(sql);
  if(sql.startsWith('rollback to savepoint'))throw cleanupError;
 });
 const result=await settle(savepoint(async()=>{throw workError;}));
 assert.equal(result.ok,false);
 if(!result.ok){
  assert.ok(contains(result.error,workError));
  assert.ok(contains(result.error,cleanupError));
 }
 assert.deepEqual(commands,['savepoint period_command_work','rollback to savepoint period_command_work']);
});

async function bounded<T>(promise:Promise<T>):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 const deadline=new Promise<never>((_,reject)=>{
  timer=setTimeout(()=>reject(new Error('synthetic wait deadline exceeded')),600);
 });
 try{return await Promise.race([promise,deadline]);}
 finally{if(timer!==undefined)clearTimeout(timer);}
}

for(const phase of ['setup','release','rollback'] as const){
 test(`caught savepoint ${phase} timeout cannot commit`,{timeout:3000},async()=>{
  const pool=new SyntheticPool('normal');
  pool.savepointTimeout=phase;
  const caught=deferred();
  const workError=new Error('synthetic savepoint work failure');
  let workCalled=false;
  let caughtError:unknown;
  let didCatch=false;
  const result=settle(new PostgresKpiPeriodStore(pool as unknown as Pool,scope).transaction(scope,async tx=>{
   try{
    await tx.withSavepoint(async()=>{
     workCalled=true;
     if(phase==='rollback')throw workError;
     return 7;
    });
   }catch(error){
    didCatch=true;
    caughtError=error;
    caught.resolve();
   }
   return 42;
  }));
  try{
   await bounded(pool.entered.promise);
   await bounded(caught.promise);
   await bounded(turn());
   const first=pool.acquisitions[0];
   const target=phase==='setup'?'savepoint period_command_work'
    :phase==='release'?'release savepoint period_command_work'
    :'rollback to savepoint period_command_work';
   assert.ok(first.started.includes(target));
   assert.equal(pool.savepointFinished,false);
   assert.equal(first.started.some(sql=>sql==='commit'||sql==='rollback'),false);
  }finally{
   pool.gate.resolve();
  }
  const outcome=await bounded(result);
  const first=pool.acquisitions[0];
  assert.equal(didCatch,true);
  assert.ok(contains(caughtError,pool.original));
  assert.equal(workCalled,phase!=='setup');
  if(phase==='rollback')assert.ok(contains(caughtError,workError));
  assert.equal(outcome.ok,false);
  if(!outcome.ok){
   assert.ok(contains(outcome.error,pool.original));
   if(phase==='rollback')assert.ok(contains(outcome.error,workError));
  }
  assert.equal(first.issued.includes('commit'),false);
 });
}

for(const workFails of [false,true]){
 test(`synchronous release throw is never retried (work fails: ${workFails})`,{timeout:2000},async()=>{
  const pool=new SyntheticPool('normal');
  pool.throwRelease=true;
  const result=await settle(invoke(pool,'transaction',async()=>{
   if(workFails)throw pool.original;
   return 17;
  }));
  assert.equal(pool.acquisitions[0].releaseCalls,1);
  assert.equal(result.ok,false);
  if(workFails){
   assert.equal(result.ok,false);
   if(!result.ok)assert.ok(contains(result.error,pool.original));
  }
 });
}

test('cleanup wrapper keeps routine diagnostics free of synthetic secrets',{timeout:2000},async()=>{
 const pool=new SyntheticPool('work-fails',true);
 const result=settle(invoke(pool,'transaction',async()=>{throw pool.original;}));
 try{await pool.entered.promise;}finally{pool.gate.resolve();}
 const failure=await result;
 assert.equal(failure.ok,false);
 if(!failure.ok){
  assert.ok(contains(failure.error,pool.original));
  assert.ok(contains(failure.error,pool.rollbackError));
  const routine=[JSON.stringify(failure.error),inspect(failure.error),safeErrorCode(failure.error)].join('\n');
  assert.doesNotMatch(routine,/synthetic-original-secret|synthetic-rollback-secret/);
 }
});

function assertOutcome(error:unknown, message:RegExp){
 assert.ok(error instanceof Error);
 assert.match(error.message,message);
 const routine=[JSON.stringify(error),inspect(error),safeErrorCode(error)].join('\n');
 assert.doesNotMatch(routine,/synthetic-original-secret|synthetic-rollback-secret|synthetic socket failure|synthetic release failure/);
}

for(const entry of entries){
 for(const fault of ['commit-socket','release-socket','release-throw','release-both'] as const){
  test(`${entry}: acknowledged COMMIT remains known after ${fault}`,{timeout:2000},async()=>{
   const pool=new SyntheticPool('normal');
   pool.faultOnCommit=fault==='commit-socket';
   pool.faultOnRelease=fault==='release-socket'||fault==='release-both';
   pool.throwRelease=fault==='release-throw'||fault==='release-both';
   const outcome=await settle(invoke(pool,entry,async()=>42));
   const first=pool.acquisitions[0];
   assert.equal(outcome.ok,false);
   assert.ok(first.commands.includes('COMMIT'));
   assert.equal(first.issued.filter(sql=>sql==='commit').length,1);
   assert.equal(first.issued.includes('rollback'),false);
   assert.equal(first.releaseCalls,1);
   if(pool.faultOnCommit||pool.faultOnRelease)assert.ok(first.socketListeners>0);
   if(pool.faultOnCommit)assert.ok(first.releaseArguments[0]);
   if(!outcome.ok){
    assertOutcome(outcome.error,/transaction committed/i);
    assert.equal((outcome.error as Error & {readonly outcome?:unknown}).outcome,'committed');
    assert.doesNotMatch((outcome.error as Error).message,/uncertain/i);
    if(pool.faultOnCommit||pool.faultOnRelease)assert.ok(contains(outcome.error,pool.socketError));
    if(pool.throwRelease)assert.ok(contains(outcome.error,pool.releaseError));
   }
  });
 }

 test(`${entry}: missing COMMIT tag is uncertain and retains rollback failure`,{timeout:2000},async()=>{
  const pool=new SyntheticPool('normal',true);
  pool.missingCommitTag=true;
  pool.gate.resolve();
  const outcome=await settle(invoke(pool,entry,async()=>42));
  const first=pool.acquisitions[0];
  assert.equal(outcome.ok,false);
  if(!outcome.ok){
   assertOutcome(outcome.error,/outcome is uncertain/i);
   assert.equal((outcome.error as Error & {readonly outcome?:unknown}).outcome,'uncertain');
   assert.ok(contains(outcome.error,pool.rollbackError));
  }
  assert.ok(first.issued.includes('rollback'));
  assert.ok(first.releaseArguments[0]);
  assert.equal(first.releaseCalls,1);
  assert.equal(await invoke(pool,entry,async()=>17),17);
  assert.notEqual(pool.acquisitions[1],first);
 });

 test(`${entry}: COMMIT rejection stays known even with release socket failure`,{timeout:2000},async()=>{
  const pool=new SyntheticPool('commit-rollback');
  pool.faultOnRelease=true;
  const outcome=await settle(invoke(pool,entry,async()=>{
   try{await pool.acquisitions[0].query('select synthetic_failure');}catch{}
   return 42;
  }));
  const first=pool.acquisitions[0];
  assert.equal(outcome.ok,false);
  assert.ok(first.commands.includes('ROLLBACK'));
  assert.equal(first.releaseCalls,1);
  assert.ok(first.socketListeners>0);
  if(!outcome.ok){
   assertOutcome(outcome.error,/rejected.*ROLLBACK/i);
   assert.equal((outcome.error as Error & {readonly outcome?:unknown}).outcome,'rejected');
   assert.doesNotMatch((outcome.error as Error).message,/uncertain|committed/i);
   assert.ok(contains(outcome.error,pool.socketError));
  }
 });

 test(`${entry}: caught SQL failure cannot turn a ROLLBACK command tag into success`,{timeout:2000},async()=>{
  const pool=new SyntheticPool('commit-rollback');
  const result=await settle(invoke(pool,entry,async()=>{
   try{await pool.acquisitions[0].query('select synthetic_failure');}
   catch(error){assert.equal(error,pool.original);}
   return 42;
  }));
  assert.equal(pool.acquisitions[0].commands.includes('ROLLBACK'),true);
  assert.equal(result.ok,false);
 });

 test(`${entry}: checked-out socket error is observed and prevents success or reuse`,{timeout:2000},async()=>{
  const pool=new SyntheticPool('normal');
  const active=deferred(),resume=deferred();
  const result=settle(invoke(pool,entry,async()=>{
   active.resolve();
   await resume.promise;
   return 42;
  }));
  let listeners:number;
  try{
   await active.promise;
   listeners=pool.acquisitions[0].socketFault();
  }finally{resume.resolve();}
  const failure=await result;
  assert.ok(listeners>0,'checkout must have an error listener');
  assert.equal(failure.ok,false);
  if(!failure.ok)assert.ok(contains(failure.error,pool.socketError));
  const first=pool.acquisitions[0];
  assert.equal(first.releaseCalls,1);
  assert.equal(await invoke(pool,entry,async()=>17),17);
  assert.notEqual(pool.acquisitions[1],first);
 });

 test(`${entry}: successful transaction returns a result and reuses its healthy client`,{timeout:2000},async()=>{
  const pool=new SyntheticPool('normal');
  assert.deepEqual(await invoke(pool,entry,async()=>({value:42})),{value:42});
  const first=pool.acquisitions[0];
  assert.equal(first.state,'idle');
  assert.equal(first.commands.at(-1),'COMMIT');
  assert.equal(pool.idle,first);
  assert.equal(await invoke(pool,entry,async()=>17),17);
  assert.equal(pool.acquisitions[1],first);
 });

 test(`${entry}: successful rollback preserves the work failure and leaves the pool usable`,{timeout:2000},async()=>{
  const pool=new SyntheticPool('normal');
  const failure=await settle(invoke(pool,entry,async()=>{throw pool.original;}));
  assert.equal(failure.ok,false);
  if(!failure.ok)assert.equal(failure.error,pool.original);
  assert.equal(await invoke(pool,entry,async()=>17),17);
 });

 for(const mode of ['begin-fails','work-fails'] as const){
  test(`${entry}: ${mode} and rollback failure evict without hiding either error`,{timeout:2000},async()=>{
   const pool=new SyntheticPool(mode,true);
   const firstResult=settle(invoke(pool,entry,async()=>{
    if(mode==='work-fails')throw pool.original;
    return 1;
   }));
   let secondResult:ReturnType<typeof settle>|undefined;
   try{
    await pool.entered.promise;
    const first=pool.acquisitions[0];
    secondResult=settle(invoke(pool,entry,async()=>2));
    await turn();
    assert.ok(pool.acquisitions.slice(1).every(client=>client!==first));
   }finally{pool.gate.resolve();}
   const failure=await firstResult;
   const second=await secondResult!;
   assert.equal(failure.ok,false);
   if(!failure.ok){
    assert.ok(contains(failure.error,pool.original),'original failure must remain observable');
    assert.ok(contains(failure.error,pool.rollbackError),'rollback failure must remain observable');
   }
   assert.equal(second.ok,true);
   if(second.ok)assert.equal(second.value,2);
   assert.notEqual(pool.acquisitions[1],pool.acquisitions[0]);
  });
 }

 test(`${entry}: timed-out COMMIT is an error and its client is not reused`,{timeout:2000},async()=>{
  const pool=new SyntheticPool('commit-timeout');
  const firstResult=settle(invoke(pool,entry,async()=>1));
  let secondResult:ReturnType<typeof settle>|undefined;
  try{
   await pool.entered.promise;
   const first=pool.acquisitions[0];
   secondResult=settle(invoke(pool,entry,async()=>2));
   await turn();
   assert.ok(pool.acquisitions.slice(1).every(client=>client!==first));
  }finally{pool.gate.resolve();}
  const failure=await firstResult;
  const second=await secondResult!;
  assert.equal(failure.ok,false);
  if(!failure.ok){
   assert.ok(contains(failure.error,pool.original));
   assertOutcome(failure.error,/outcome is uncertain/i);
   assert.equal((failure.error as Error & {readonly outcome?:unknown}).outcome,'uncertain');
  }
  assert.equal(second.ok,true);
  if(second.ok)assert.equal(second.value,2);
  assert.notEqual(pool.acquisitions[1],pool.acquisitions[0]);
 });
}
