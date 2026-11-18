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
  async query(sql:string){if(sql==='commit'){entered.resolve();await gate.promise;return {command:'COMMIT'};}return {command:'ROLLBACK'};}
  release(){}
 }
 let fail:((error:unknown,options:{outcome:'uncertain'})=>void)|undefined;
 const result=settle(postgresTransaction(new Client() as unknown as PoolClient,async tx=>{
  fail=tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void;return 1;
 }));
 await entered.promise;assert.ok(fail);fail(timeout,{outcome:'uncertain'});gate.resolve();
 const outcome=await result;assert.equal(outcome.ok,false);
 if(!outcome.ok)assert.equal((outcome.error as {outcome?:unknown}).outcome,'uncertain');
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
 if(!result.ok)assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');
});
