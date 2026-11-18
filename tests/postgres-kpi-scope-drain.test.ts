import test from 'node:test';
import assert from 'node:assert/strict';
import {PostgresKpiTransactionScope} from '../server/postgres-kpi-transaction-scope.ts';

function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
function has(root:unknown,target:unknown):boolean{
 const pending:unknown[]=[root],seen=new Set<unknown>();while(pending.length){const value=pending.shift();if(Object.is(value,target))return true;if(!value||typeof value!=='object'||seen.has(value))continue;seen.add(value);
  const keys=Array.isArray(value)?Object.keys(value):value instanceof Error?['transactionErrors','cause']:[];
  for(const key of keys){const descriptor=Object.getOwnPropertyDescriptor(value,key);if(descriptor&&'value'in descriptor)pending.push(descriptor.value);}}
 return false;
}
function cyclic(root:unknown):boolean{
 const active=new Set<object>(),seen=new Set<object>();
 const visit=(value:unknown):boolean=>{if(!value||typeof value!=='object')return false;if(active.has(value))return true;if(seen.has(value))return false;active.add(value);
  const keys=Array.isArray(value)?Object.keys(value):value instanceof Error?['transactionErrors','cause']:[];
  for(const key of keys){const d=Object.getOwnPropertyDescriptor(value,key);if(d&&'value'in d&&visit(d.value))return true;}
  active.delete(value);seen.add(value);return false;};return visit(root);
}
const outcome=<T>(promise:Promise<T>)=>promise.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));

for(const value of [undefined,null,Error('operation failure')] as const)test(`draining retains detached rejection ${String(value)}`,{timeout:3000},async()=>{
 const entered=deferred(),gate=deferred(),scope=new PostgresKpiTransactionScope(()=>{});
 const result=outcome(scope.runRoot(async()=>{void scope.operation(async()=>{entered.resolve();await gate.promise;throw value;});return 1;}));
 await entered.promise;await new Promise<void>(resolve=>setImmediate(resolve));gate.resolve();
 const final=await result;assert.equal(final.ok,false);if(!final.ok){assert.ok(has(final.error,value));assert.ok(has(final.error,scope.error));assert.equal(cyclic(final.error),false);}
});

test('root error and a distinct drained operation error both survive',{timeout:3000},async()=>{
 const entered=deferred(),gate=deferred(),scope=new PostgresKpiTransactionScope(()=>{}),root=Error('root'),operation=Error('operation');
 const result=outcome(scope.runRoot(async()=>{void scope.operation(async()=>{entered.resolve();await gate.promise;throw operation;});throw root;}));
 await entered.promise;await new Promise<void>(resolve=>setImmediate(resolve));gate.resolve();
 const final=await result;assert.equal(final.ok,false);if(!final.ok){assert.ok(has(final.error,root));assert.ok(has(final.error,operation));assert.ok(has(final.error,scope.error));assert.equal(cyclic(final.error),false);}
});

test('a detached nested child error survives both drain levels',{timeout:3000},async()=>{
 const entered=deferred(),gate=deferred(),scope=new PostgresKpiTransactionScope(()=>{}),child=Error('child');
 const result=outcome(scope.runRoot(async()=>{void scope.operation(async()=>{void scope.runChild(async()=>{entered.resolve();await gate.promise;throw child;});return 1;});return 1;}));
 await entered.promise;await new Promise<void>(resolve=>setImmediate(resolve));gate.resolve();
 const final=await result;assert.equal(final.ok,false);if(!final.ok){assert.ok(has(final.error,child));assert.ok(has(final.error,scope.error));assert.equal(cyclic(final.error),false);}
});
