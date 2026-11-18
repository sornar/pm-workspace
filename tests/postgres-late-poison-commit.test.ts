import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {PoolClient} from 'pg';
import {postgresTransaction} from '../server/postgres-failed-transaction.ts';

// Synthetic late-signal counterexamples; they do not demonstrate a live database race.
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
const settle=<T>(p:Promise<T>)=>p.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));

test('a late uncertainty signal before COMMIT acknowledgement must not return ordinary success',async()=>{
 const entered=deferred(),gate=deferred(),timeout=Error('synthetic late timeout');
 class Client extends EventEmitter {
  releaseArgument:unknown;
  async query(sql:string){if(sql==='commit'){entered.resolve();await gate.promise;return {command:'COMMIT'};}return {command:'ROLLBACK'};}
  release(error?:unknown){this.releaseArgument=error;}
 }
 const client=new Client();
 let fail:((error:unknown,options:{outcome:'uncertain'})=>void)|undefined;
 const result=settle(postgresTransaction(client as unknown as PoolClient,async tx=>{
  fail=tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void;return 1;
 }));
 await entered.promise;assert.ok(fail);fail(timeout,{outcome:'uncertain'});gate.resolve();
 const outcome=await result;assert.equal(outcome.ok,false);
 if(!outcome.ok){
  assert.equal((outcome.error as {outcome?:unknown}).outcome,'uncertain');
  assert.ok((outcome.error as {transactionErrors:unknown[]}).transactionErrors.includes(timeout));
  assert.equal((outcome.error as {commitCommandTag?:unknown}).commitCommandTag,'COMMIT');
  assert.equal(Object.keys(outcome.error as object).includes('commitCommandTag'),false);
 }
 assert.ok(client.releaseArgument,'a client known to be poisoned before release is discarded');
});

test('a late uncertainty signal during release must not return ordinary success',async()=>{
 const timeout=Error('synthetic late timeout');
 class Client extends EventEmitter {
  onRelease:()=>void=()=>{};
  async query(sql:string){return {command:sql==='commit'?'COMMIT':'ROLLBACK'};}
  release(){this.onRelease();}
 }
 const client=new Client();
 const result=await settle(postgresTransaction(client as unknown as PoolClient,async tx=>{
  client.onRelease=()=>{(tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void)(timeout,{outcome:'uncertain'});};
  return 1;
 }));
 assert.equal(result.ok,false);
 if(!result.ok){
  assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');
  assert.ok((result.error as {transactionErrors:unknown[]}).transactionErrors.includes(timeout));
  assert.equal((result.error as {commitCommandTag?:unknown}).commitCommandTag,'COMMIT');
 }
});

test('a late uncertainty signal before release discards the client and keeps the COMMIT tag',async()=>{
 const timeout=Error('synthetic late timeout');
 class Client extends EventEmitter {
  releaseArgument:unknown;
  async query(sql:string){return {command:sql==='commit'?'COMMIT':'ROLLBACK'};}
  release(error?:unknown){this.releaseArgument=error;}
 }
 const client=new Client();let signal:((error:unknown,options:{outcome:'uncertain'})=>void)|undefined;
 const result=await settle(postgresTransaction(client as unknown as PoolClient,async tx=>{
  signal=tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void;return 1;
 },()=>{assert.ok(signal);signal(timeout,{outcome:'uncertain'});}));
 assert.equal(result.ok,false);
 if(!result.ok){
  assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');
  assert.equal((result.error as {commitCommandTag?:unknown}).commitCommandTag,'COMMIT');
  assert.ok((result.error as {transactionErrors:unknown[]}).transactionErrors.includes(timeout));
 }
 assert.ok(client.releaseArgument);
});

function contains(root:unknown,target:unknown):boolean{
 const seen=new Set<unknown>();
 function visit(value:unknown):boolean{
  if(Object.is(value,target))return true;
  if(value===null||(typeof value!=='object'&&typeof value!=='function')||seen.has(value))return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key=>{
   const descriptor=Object.getOwnPropertyDescriptor(value,key);
   return !!descriptor&&'value' in descriptor&&visit(descriptor.value);
  });
 }
 return visit(root);
}

function hasCycle(root:unknown):boolean{
 const visiting=new Set<unknown>(),visited=new Set<unknown>();
 function visit(value:unknown):boolean{
  if(value===null||(typeof value!=='object'&&typeof value!=='function'))return false;
  if(visiting.has(value))return true;
  if(visited.has(value))return false;
  visiting.add(value);
  for(const key of Object.getOwnPropertyNames(value)){
   const descriptor=Object.getOwnPropertyDescriptor(value,key);
   if(descriptor&&'value' in descriptor&&visit(descriptor.value))return true;
  }
  visiting.delete(value);visited.add(value);return false;
 }
 return visit(root);
}

for(const tag of ['ROLLBACK','UNKNOWN',undefined] as const){
 test(`ordinary poison during rollback after ${String(tag)} COMMIT response is uncertain`,async()=>{
  const entered=deferred(),gate=deferred(),failure=Error('late poison');
  class Client extends EventEmitter {
   releaseArgument:unknown;
   async query(sql:string){
    if(sql==='commit')return {command:tag};
    entered.resolve();await gate.promise;return {command:'ROLLBACK'};
   }
   release(error?:unknown){this.releaseArgument=error;}
  }
  const client=new Client();let signal:((error:unknown)=>void)|undefined;
  const result=settle(postgresTransaction(client as unknown as PoolClient,async tx=>{signal=tx.fail;return 1;}));
  await entered.promise;assert.ok(signal);signal(failure);gate.resolve();
  const outcome=await result;assert.equal(outcome.ok,false);
  if(!outcome.ok){
   assert.equal((outcome.error as {outcome?:unknown}).outcome,'uncertain');
   assert.ok(contains(outcome.error,failure));
   if(tag==='ROLLBACK'){
    assert.equal((outcome.error as {commitCommandTag?:unknown}).commitCommandTag,'ROLLBACK');
    assert.equal(Object.keys(outcome.error as object).includes('commitCommandTag'),false);
   }else assert.equal(Object.hasOwn(outcome.error as object,'commitCommandTag'),false);
  }
  assert.ok(client.releaseArgument);
 });
}

test('ordinary poison during rollback retains a COMMIT query error',async()=>{
 const entered=deferred(),gate=deferred(),commitError=Error('commit failed'),failure=Error('late poison');
 class Client extends EventEmitter {
  releaseArgument:unknown;
  async query(sql:string){if(sql==='commit')throw commitError;entered.resolve();await gate.promise;return {command:'ROLLBACK'};}
  release(error?:unknown){this.releaseArgument=error;}
 }
 const client=new Client();let signal:((error:unknown)=>void)|undefined;
 const result=settle(postgresTransaction(client as unknown as PoolClient,async tx=>{signal=tx.fail;return 1;}));
 await entered.promise;assert.ok(signal);signal(failure);gate.resolve();
 const outcome=await result;assert.equal(outcome.ok,false);
 if(!outcome.ok){
  assert.equal((outcome.error as {outcome?:unknown}).outcome,'uncertain');
  assert.equal(Object.hasOwn(outcome.error as object,'commitCommandTag'),false);
  assert.ok(contains(outcome.error,commitError));assert.ok(contains(outcome.error,failure));
 }
 assert.ok(client.releaseArgument);
});

for(const when of ['dispatch','hook','release'] as const){
 test(`ordinary poison at ${when} preserves COMMIT and reports uncertainty`,async()=>{
  const failure=Error('late poison');let signal:((error:unknown)=>void)|undefined;
  class Client extends EventEmitter {
   releaseArgument:unknown;
   async query(sql:string){
    if(sql==='commit'&&when==='dispatch'){assert.ok(signal);signal(failure);}
    return {command:sql==='commit'?'COMMIT':'ROLLBACK'};
   }
   release(error?:unknown){this.releaseArgument=error;if(when==='release'){assert.ok(signal);signal(failure);}}
  }
  const client=new Client();
  const outcome=await settle(postgresTransaction(client as unknown as PoolClient,async tx=>{signal=tx.fail;return 1;},()=>{
   if(when==='hook'){assert.ok(signal);signal(failure);}
  }));
  assert.equal(outcome.ok,false);
  if(!outcome.ok){
   assert.equal((outcome.error as {outcome?:unknown}).outcome,'uncertain');
   assert.equal((outcome.error as {commitCommandTag?:unknown}).commitCommandTag,'COMMIT');
   assert.ok(contains(outcome.error,failure));
  }
  if(when==='release')assert.equal(client.releaseArgument,undefined);
  else assert.ok(client.releaseArgument);
 });
}

test('ordinary poison before COMMIT retains identity after clean rollback',async()=>{
 const failure=Error('ordinary poison');
 class Client extends EventEmitter {
  statements:string[]=[];releaseArgument:unknown;
  async query(sql:string){this.statements.push(sql);return {command:'ROLLBACK'};}
  release(error?:unknown){this.releaseArgument=error;}
 }
 const client=new Client();
 const outcome=await settle(postgresTransaction(client as unknown as PoolClient,async tx=>{tx.fail(failure);return 1;}));
 assert.equal(outcome.ok,false);if(!outcome.ok)assert.equal(outcome.error,failure);
 assert.deepEqual(client.statements,['rollback']);assert.ok(client.releaseArgument);
});

test('a first ordinary poison during pre-COMMIT rollback preserves the work failure',async()=>{
 const entered=deferred(),gate=deferred(),failure=Error('work failure');
 class Client extends EventEmitter {
  async query(){entered.resolve();await gate.promise;return {command:'ROLLBACK'};}
  release(){}
 }
 let signal:((error:unknown)=>void)|undefined;
 const result=settle(postgresTransaction(new Client() as unknown as PoolClient,async tx=>{signal=tx.fail;throw failure;}));
 await entered.promise;assert.ok(signal);signal(failure);gate.resolve();
 const outcome=await result;assert.equal(outcome.ok,false);if(!outcome.ok)assert.equal(outcome.error,failure);
});

test('a late ordinary poison after COMMIT dispatch is uncertain',async()=>{
 const entered=deferred(),gate=deferred(),failure=Error('synthetic late failure');
 class Client extends EventEmitter {
  releaseArgument:unknown;
  async query(sql:string){if(sql==='commit'){entered.resolve();await gate.promise;return {command:'COMMIT'};}return {command:'ROLLBACK'};}
  release(error?:unknown){this.releaseArgument=error;}
 }
 const client=new Client();let signal:((error:unknown)=>void)|undefined;
 const result=settle(postgresTransaction(client as unknown as PoolClient,async tx=>{signal=tx.fail;return 1;}));
 await entered.promise;assert.ok(signal);signal(failure);gate.resolve();
 const outcome=await result;assert.equal(outcome.ok,false);
 if(!outcome.ok){
  assert.equal((outcome.error as {outcome?:unknown}).outcome,'uncertain');
  assert.equal((outcome.error as {commitCommandTag?:unknown}).commitCommandTag,'COMMIT');
  assert.equal(Object.keys(outcome.error as object).includes('commitCommandTag'),false);
  assert.ok((outcome.error as {transactionErrors:unknown[]}).transactionErrors.includes(failure));
 }
 assert.ok(client.releaseArgument);
});

for(const value of [null,undefined,NaN]){
 test(`a late ordinary ${String(value)} poison retains its exact diagnostic value`,async()=>{
  const entered=deferred(),gate=deferred();
  class Client extends EventEmitter {
   async query(sql:string){if(sql==='commit'){entered.resolve();await gate.promise;return {command:'COMMIT'};}return {command:'ROLLBACK'};}
   release(){}
  }
  let signal:((error:unknown)=>void)|undefined;
  const operation=settle(postgresTransaction(new Client() as unknown as PoolClient,async tx=>{signal=tx.fail;return 1;}));
  await entered.promise;assert.ok(signal);signal(value);gate.resolve();
  const outcome=await operation;assert.equal(outcome.ok,false);
  if(!outcome.ok){
   assert.equal((outcome.error as {outcome?:unknown}).outcome,'uncertain');
   const causes=(outcome.error as {transactionErrors:unknown[]}).transactionErrors;
   assert.equal(causes.length,1);assert.equal(Object.is(causes[0],value),true);
  }
 });
}

test('repeated late poisons retain distinct values without duplicating the first',async()=>{
 const entered=deferred(),gate=deferred();
 class Client extends EventEmitter {
  async query(sql:string){if(sql==='commit'){entered.resolve();await gate.promise;return {command:'COMMIT'};}return {command:'ROLLBACK'};}
  release(){}
 }
 let signal:((error:unknown)=>void)|undefined;
 const operation=settle(postgresTransaction(new Client() as unknown as PoolClient,async tx=>{signal=tx.fail;return 1;}));
 await entered.promise;assert.ok(signal);signal(null);signal(NaN);signal(null);gate.resolve();
 const outcome=await operation;assert.equal(outcome.ok,false);
 if(!outcome.ok){
  const causes=(outcome.error as {transactionErrors:unknown[]}).transactionErrors;
  assert.equal(causes.length,2);assert.equal(causes[0],null);assert.equal(Number.isNaN(causes[1]),true);
 }
});

test('late poison with failed rollback and release retains all observed causes',async()=>{
 const entered=deferred(),gate=deferred(),failure=Error('late poison'),releaseFailure=Error('release failure');
 class Client extends EventEmitter {
  async query(sql:string){
   if(sql==='commit')return {command:'ROLLBACK'};
   entered.resolve();await gate.promise;return {command:'UNKNOWN'};
  }
  release(){throw releaseFailure;}
 }
 let signal:((error:unknown)=>void)|undefined;
 const operation=settle(postgresTransaction(new Client() as unknown as PoolClient,async tx=>{signal=tx.fail;return 1;}));
 await entered.promise;assert.ok(signal);signal(failure);gate.resolve();
 const outcome=await operation;assert.equal(outcome.ok,false);
 if(!outcome.ok){
  assert.equal((outcome.error as {outcome?:unknown}).outcome,'uncertain');
  assert.equal((outcome.error as {commitCommandTag?:unknown}).commitCommandTag,'ROLLBACK');
  assert.ok(contains(outcome.error,failure));assert.ok(contains(outcome.error,releaseFailure));
  assert.equal(hasCycle(outcome.error),false);
  const causes=(outcome.error as {transactionErrors:unknown[]}).transactionErrors;
  assert.ok(causes.some(value=>value instanceof Error&&value.message==='Rollback did not return the expected command tag.'));
 }
});
