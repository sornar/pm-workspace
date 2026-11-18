import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {PoolClient} from 'pg';
import {postgresTransaction} from '../server/postgres-failed-transaction.ts';

class Client extends EventEmitter {
 statements:string[]=[];releaseArg:unknown;onRelease?:()=>void;
 async query(sql:string){this.statements.push(sql);return {command:sql.toUpperCase(),rows:[]};}
 release(error?:unknown){this.releaseArg=error;this.onRelease?.();}
}
const outcome=<T>(promise:Promise<T>)=>promise.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));

test('an independent uncertain latch during work blocks commit and discards the client',async()=>{
 const client=new Client();
 const result=await outcome(postgresTransaction(client as unknown as PoolClient,async tx=>{tx.markUncertain();return 1;}));
 assert.equal(result.ok,false);if(!result.ok)assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');
 assert.deepEqual(client.statements,['rollback']);assert.ok(client.releaseArg);
});

test('a latch before release preserves the commit tag and discards the client',async()=>{
 const client=new Client();let mark:(()=>void)|undefined;
 const result=await outcome(postgresTransaction(client as unknown as PoolClient,async tx=>{mark=tx.markUncertain;return 1;},()=>mark?.()));
 assert.equal(result.ok,false);if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.equal((result.error as {commitCommandTag?:unknown}).commitCommandTag,'COMMIT');}
 assert.deepEqual(client.statements,['commit']);assert.ok(client.releaseArg);
});

test('a latch during release reports uncertainty even though discard is too late',async()=>{
 const client=new Client();
 const result=await outcome(postgresTransaction(client as unknown as PoolClient,async tx=>{client.onRelease=tx.markUncertain;return 1;}));
 assert.equal(result.ok,false);if(!result.ok){assert.equal((result.error as {outcome?:unknown}).outcome,'uncertain');assert.equal((result.error as {commitCommandTag?:unknown}).commitCommandTag,'COMMIT');}
 assert.deepEqual(client.statements,['commit']);assert.equal(client.releaseArg,undefined);
});
