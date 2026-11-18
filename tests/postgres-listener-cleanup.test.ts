import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {PoolClient} from 'pg';
import {postgresTransaction} from '../server/postgres-failed-transaction.ts';

function has(root:unknown,target:unknown):boolean{
 const queue:unknown[]=[root],seen=new Set<unknown>();while(queue.length){const value=queue.shift();if(value===target)return true;if(!value||typeof value!=='object'||seen.has(value))continue;seen.add(value);
  const keys=Array.isArray(value)?Object.keys(value):value instanceof Error?['transactionErrors','cause']:[];
  for(const key of keys){const d=Object.getOwnPropertyDescriptor(value,key);if(d&&'value'in d)queue.push(d.value);}}
 return false;
}

for(const mode of ['work','uncertain','committed'] as const)test(`${mode}: a throwing removeListener observer retains the outcome and errors`,async()=>{
 const original=Error('synthetic work'),cleanup=Error('synthetic listener cleanup');
 class Client extends EventEmitter {
  statements:string[]=[];releaseArg:unknown;
  async query(sql:string){this.statements.push(sql);return {command:sql.toUpperCase(),rows:[]};}
  release(error?:unknown){this.releaseArg=error;}
 }
 const client=new Client();client.on('removeListener',name=>{if(name==='error')throw cleanup;});
 const result=await postgresTransaction(client as unknown as PoolClient,async tx=>{
  if(mode==='work')throw original;
  if(mode==='uncertain')tx.fail(original,{outcome:'uncertain'});
  return 1;
 }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
 assert.equal(result.ok,false);
 if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,mode==='work'?'rejected':mode);assert.ok(has(result.error,cleanup));if(mode!=='committed')assert.ok(has(result.error,original));}
 if(mode==='committed'){assert.ok(client.statements.includes('commit'));assert.equal(client.releaseArg,undefined);}
 else {assert.ok(client.statements.includes('rollback'));assert.ok(client.releaseArg);}
});
