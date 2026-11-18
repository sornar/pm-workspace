import test from 'node:test';
import assert from 'node:assert/strict';
import {DemoKpiTransactionScope} from '../server/demo-kpi-transaction-scope.ts';

function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
const settle=<T>(promise:Promise<T>)=>promise.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
function references(root:unknown,target:unknown):boolean{
 const seen=new Set<unknown>(),stack=[root];let count=0;
 while(stack.length){
  const value=stack.pop();if(value===target)return true;
  if(value===null||(typeof value!=='object'&&typeof value!=='function')||seen.has(value))continue;
  seen.add(value);if(++count>10000)throw Error('Synthetic reference traversal exceeded limit');
  if(value instanceof Map)for(const [key,item] of value){stack.push(key,item);}
  if(value instanceof Set)for(const item of value)stack.push(item);
  const proto=Object.getPrototypeOf(value);
  if(proto&&![Object.prototype,Function.prototype,Error.prototype,Array.prototype,Map.prototype,Set.prototype].includes(proto))stack.push(proto);
  for(const key of Reflect.ownKeys(value)){
   const descriptor=Object.getOwnPropertyDescriptor(value,key);if(descriptor&&'value' in descriptor)stack.push(descriptor.value);
  }
 }
 return false;
}

for(const kind of ['prototype','map','set'] as const){
 test(`scope poison cannot be masked or inserted back through ${kind}`,async()=>{
  const scope=new DemoKpiTransactionScope(),gate=deferred();let held:Promise<unknown>|undefined;
  const result=settle(scope.runRoot(async()=>{
   held=settle(scope.operation(()=>gate.promise));
   assert.equal((await settle(scope.operation(async()=>1))).ok,false);
   const poison=scope.error;
   throw kind==='prototype'?Object.create(poison):kind==='map'?new Map([['key',poison]]):new Set([poison]);
  }));
  const outcome=await result;gate.resolve();assert.ok(held);await held;
  assert.equal(outcome.ok,false);if(!outcome.ok)assert.equal(outcome.error,scope.error);
  const diagnostics=(scope.error as Error & {transactionErrors:unknown[]}).transactionErrors;
  assert.equal(references(diagnostics,scope.error),false);
 });
}
