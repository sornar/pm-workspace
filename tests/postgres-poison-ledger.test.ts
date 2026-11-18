import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {PoolClient} from 'pg';
import {postgresTransaction} from '../server/postgres-failed-transaction.ts';

class Client extends EventEmitter {
 statements:string[]=[];releases:unknown[]=[];
 async query(sql:string){this.statements.push(sql);return {command:sql.toUpperCase(),rows:[]};}
 release(error?:unknown){this.releases.push(error);}
}
function has(root:unknown,target:unknown):boolean{
 const queue:unknown[]=[root],seen=new Set<unknown>();
 while(queue.length){const value=queue.shift();if(Object.is(value,target))return true;
  if(!value||typeof value!=='object'||seen.has(value))continue;seen.add(value);
  if(Array.isArray(value)){for(const item of value)queue.push(item);continue;}
  if(value instanceof Error)for(const key of ['transactionErrors','cause']){const descriptor=Object.getOwnPropertyDescriptor(value,key);if(descriptor&&'value'in descriptor)queue.push(descriptor.value);}
 }return false;
}
function hasCycle(root:unknown):boolean{
 const active=new Set<object>(),done=new Set<object>();
 const visit=(value:unknown):boolean=>{if(!value||typeof value!=='object')return false;if(active.has(value))return true;if(done.has(value))return false;
  active.add(value);const keys=Array.isArray(value)?Object.keys(value):value instanceof Error?['transactionErrors','cause']:[];
  for(const key of keys){const descriptor=Object.getOwnPropertyDescriptor(value,key);if(descriptor&&'value'in descriptor&&visit(descriptor.value))return true;}
  active.delete(value);done.add(value);return false;};
 return visit(root);
}

test('poison bookkeeping retains a later failure without exposing its mutable receiver',async()=>{
 const client=new Client(),first=new Error('synthetic first'),second=new Error('synthetic second');
 const descriptor=Object.getOwnPropertyDescriptor(Array.prototype,'push');assert.ok(descriptor&&'value'in descriptor);
 const original=descriptor.value;let intercepted=0,notificationThrown=false;
 const result=await postgresTransaction(client as unknown as PoolClient,async tx=>{
  tx.fail(first,{outcome:'uncertain'});
  Object.defineProperty(Array.prototype,'push',{...descriptor,value:function(this:unknown,...args:unknown[]){
   if(args[0]===second){intercepted++;const error=new Error('synthetic receiver exposure');Object.defineProperty(error,'cause',{value:this});throw error;}
   return Reflect.apply(original,this,args);
  }});
  try{tx.fail(second,{outcome:'uncertain'});}catch{notificationThrown=true;}
  finally{Object.defineProperty(Array.prototype,'push',descriptor);}
  return 'caller continued';
 }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
 assert.equal(intercepted,0);assert.equal(notificationThrown,false);assert.equal(result.ok,false);
 if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(result.error,first));assert.ok(has(result.error,second));}
 assert.ok(client.statements.includes('rollback'));assert.equal(client.statements.includes('commit'),false);assert.ok(client.releases[0]);
});

test('ordered additional failures preserve identity and duplicate-primary filtering',async()=>{
 const client=new Client(),first=new Error('first'),second=new Error('second'),third=new Error('third');
 const result=await postgresTransaction(client as unknown as PoolClient,async tx=>{
  tx.fail(first,{outcome:'uncertain'});tx.fail(second,{outcome:'uncertain'});tx.fail(first,{outcome:'uncertain'});tx.fail(third,{outcome:'uncertain'});return 1;
 }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
 assert.equal(result.ok,false);if(!result.ok){const errors=(result.error as {transactionErrors:unknown[]}).transactionErrors;
  const original=(errors[0] as {transactionErrors:unknown[]}).transactionErrors;assert.deepEqual(original,[first,second,third]);}
});

for(const behavior of ['throw','reenter'] as const)test(`snapshot does not invoke inherited numeric setter (${behavior})`,async()=>{
 class NoArrayClient extends EventEmitter {
  rollback=false;commit=false;releaseArg:unknown;
  async query(sql:string){if(sql==='rollback')this.rollback=true;if(sql==='commit')this.commit=true;return {command:sql.toUpperCase(),rows:[]};}
  release(error?:unknown){this.releaseArg=error;}
 }
 const client=new NoArrayClient(),first=new Error('synthetic first'),second=new Error('synthetic second'),third=new Error('synthetic reentrant');
 const descriptor=Object.getOwnPropertyDescriptor(Array.prototype,'0');let intercepted=0;
 const restore=()=>{if(descriptor)Object.defineProperty(Array.prototype,'0',descriptor);else Reflect.deleteProperty(Array.prototype,'0');};
 let signal:((error:unknown,options?:{outcome:'uncertain'})=>void)|undefined;
 try{
  const outcome=await postgresTransaction(client as unknown as PoolClient,async tx=>{signal=tx.fail;tx.fail(first,{outcome:'uncertain'});tx.fail(second,{outcome:'uncertain'});return 1;},()=>{
   Object.defineProperty(Array.prototype,'0',{configurable:true,set(value:unknown){
    Object.defineProperty(this,'0',{value,writable:true,enumerable:true,configurable:true});
    if(value===second){intercepted++;restore();if(behavior==='throw')throw Error('synthetic inherited setter');signal?.(third,{outcome:'uncertain'});}
   }});
  }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
  restore();assert.equal(intercepted,0);assert.equal(outcome.ok,false);
  if(!outcome.ok){assert.equal((outcome.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(outcome.error,first));assert.ok(has(outcome.error,second));assert.equal(hasCycle(outcome.error),false);}
  assert.equal(client.rollback,true);assert.equal(client.commit,false);assert.ok(client.releaseArg);
 }finally{restore();}
});

for(const [first,repeat,additional] of [[NaN,NaN,1],[-0,-0,0],[0,0,-0]] as const)test(`primary duplicate uses Object.is (${String(first)}, ${Object.is(first,-0)?'negative zero':'other'})`,async()=>{
 const client=new Client();const result=await postgresTransaction(client as unknown as PoolClient,async tx=>{
  tx.fail(first,{outcome:'uncertain'});tx.fail(repeat,{outcome:'uncertain'});tx.fail(additional,{outcome:'uncertain'});tx.fail(additional,{outcome:'uncertain'});return 1;
 }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
 assert.equal(result.ok,false);if(!result.ok){const errors=(result.error as {transactionErrors:unknown[]}).transactionErrors;
  const original=(errors[0] as {transactionErrors:unknown[]}).transactionErrors;assert.deepEqual(original,[first,additional,additional]);}
});

test('a reentrant options getter preserves failure order',async()=>{
 const client=new Client(),first=new Error('first'),second=new Error('second'),third=new Error('third');
 const result=await postgresTransaction(client as unknown as PoolClient,async tx=>{
  tx.fail(first,{outcome:'uncertain'});tx.fail(second,{get outcome(){tx.fail(third,{outcome:'uncertain'});return 'uncertain' as const;}});return 1;
 }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
 assert.equal(result.ok,false);if(!result.ok){const errors=(result.error as {transactionErrors:unknown[]}).transactionErrors;
  const original=(errors[0] as {transactionErrors:unknown[]}).transactionErrors;assert.deepEqual(original,[first,third,second]);assert.equal(hasCycle(result.error),false);}
});

test('diagnostic snapshot does not call a later replaced Object.defineProperty',async()=>{
 const client=new Client(),first=new Error('synthetic first'),second=new Error('synthetic second');
 const descriptor=Object.getOwnPropertyDescriptor(Object,'defineProperty');assert.ok(descriptor&&'value'in descriptor);
 const original=Object.defineProperty;let intercepted=0;
 const restore=()=>{original(Object,'defineProperty',descriptor);};
 try{
  const result=await postgresTransaction(client as unknown as PoolClient,async tx=>{
   tx.fail(first,{outcome:'uncertain'});tx.fail(second,{outcome:'uncertain'});return 1;
  },()=>{
   original(Object,'defineProperty',{...descriptor,value(target:object,key:PropertyKey,property:PropertyDescriptor){
    if(Array.isArray(target)&&property.value===second){intercepted++;throw Error('synthetic replaced intrinsic');}
    return original(target,key,property);
   }});
  }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
  restore();assert.equal(intercepted,0);assert.equal(result.ok,false);
  if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(result.error,first));assert.ok(has(result.error,second));assert.equal(hasCycle(result.error),false);}
 }finally{restore();}
});

for(const additional of [false,true])for(const behavior of ['throw','cycle'] as const)test(`final aggregation avoids an inherited setter (additional: ${additional}, ${behavior})`,async()=>{
 class NoArrayClient extends EventEmitter {
  rollback=false;releaseArg:unknown;
  async query(sql:string){if(sql==='rollback')this.rollback=true;return {command:sql.toUpperCase(),rows:[]};}
  release(error?:unknown){this.releaseArg=error;}
 }
 const client=new NoArrayClient(),first=new Error('synthetic first'),second=new Error('synthetic second');
 const descriptor=Object.getOwnPropertyDescriptor(Array.prototype,'0');let intercepted=0;
 const restore=()=>{if(descriptor)Object.defineProperty(Array.prototype,'0',descriptor);else Reflect.deleteProperty(Array.prototype,'0');};
 try{
  const result=await postgresTransaction(client as unknown as PoolClient,async tx=>{
   tx.fail(first,{outcome:'uncertain'});if(additional)tx.fail(second,{outcome:'uncertain'});return 1;
  },()=>{
   Object.defineProperty(Array.prototype,'0',{configurable:true,set(value:unknown){
    const targeted=value===first||value instanceof Error&&value.message==='Transaction work and savepoint cleanup failed.';
    if(targeted){intercepted++;restore();if(behavior==='throw')throw Error('synthetic aggregation setter');Object.defineProperty(value as Error,'cause',{value:this});}
    Object.defineProperty(this,'0',{value,writable:true,enumerable:true,configurable:true});
   }});
  }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
  restore();assert.equal(intercepted,0);assert.equal(result.ok,false);
  if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(result.error,first));if(additional)assert.ok(has(result.error,second));assert.equal(hasCycle(result.error),false);}
  assert.equal(client.rollback,true);assert.ok(client.releaseArg);
 }finally{restore();}
});

test('late poison after COMMIT keeps both failures with an inherited setter',async()=>{
 class NoArrayClient extends EventEmitter {
  releaseArg:unknown;
  async query(sql:string){return {command:sql.toUpperCase(),rows:[]};}
  release(error?:unknown){this.releaseArg=error;}
 }
 const client=new NoArrayClient(),first=new Error('late first'),second=new Error('late second');
 const descriptor=Object.getOwnPropertyDescriptor(Array.prototype,'0');let intercepted=0;
 const restore=()=>{if(descriptor)Object.defineProperty(Array.prototype,'0',descriptor);else Reflect.deleteProperty(Array.prototype,'0');};
 let signal:((error:unknown,options?:{outcome:'uncertain'})=>void)|undefined;
 try{
  const result=await postgresTransaction(client as unknown as PoolClient,async tx=>{signal=tx.fail;return 1;},()=>{
   signal?.(first,{outcome:'uncertain'});signal?.(second,{outcome:'uncertain'});
   Object.defineProperty(Array.prototype,'0',{configurable:true,set(value:unknown){if(value===first){intercepted++;throw Error('synthetic setter');}Object.defineProperty(this,'0',{value,writable:true,enumerable:true,configurable:true});}});
  }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
  restore();assert.equal(intercepted,0);assert.equal(result.ok,false);
  if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.equal((result.error as {commitCommandTag?:unknown}).commitCommandTag,'COMMIT');assert.ok(has(result.error,first));assert.ok(has(result.error,second));assert.equal(hasCycle(result.error),false);}
  assert.ok(client.releaseArg);
 }finally{restore();}
});

for(const [slot,target] of [['1','hook'],['2','release']] as const)test(`cleanup diagnostic at slot ${slot} avoids an inherited setter`,async()=>{
 const first=new Error('synthetic first'),hookError=new Error('synthetic hook'),releaseError=new Error('synthetic release');
 class NoArrayClient extends EventEmitter {
  async query(sql:string){return {command:sql.toUpperCase(),rows:[]};}
  release(){throw releaseError;}
 }
 const descriptor=Object.getOwnPropertyDescriptor(Array.prototype,slot);let intercepted=0;
 const restore=()=>{if(descriptor)Object.defineProperty(Array.prototype,slot,descriptor);else Reflect.deleteProperty(Array.prototype,slot);};
 try{
  const result=await postgresTransaction(new NoArrayClient() as unknown as PoolClient,async tx=>{tx.fail(first,{outcome:'uncertain'});return 1;},()=>{
   Object.defineProperty(Array.prototype,slot,{configurable:true,set(value:unknown){
    if(value===(target==='hook'?hookError:releaseError)){intercepted++;throw Error('synthetic cleanup setter');}
    Object.defineProperty(this,slot,{value,writable:true,enumerable:true,configurable:true});
   }});
   throw hookError;
  }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
  restore();assert.equal(intercepted,0);assert.equal(result.ok,false);
  if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.ok(has(result.error,first));assert.ok(has(result.error,hookError));assert.ok(has(result.error,releaseError));}
 }finally{restore();}
});
