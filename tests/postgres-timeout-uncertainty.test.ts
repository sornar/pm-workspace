import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {PoolClient} from 'pg';
import {postgresTransaction} from '../server/postgres-failed-transaction.ts';

// Synthetic control of cleanup classification; it does not model a real socket.
class Client extends EventEmitter {
 statements:string[]=[];releaseError=Error('synthetic release');socketError=Error('synthetic socket');
 readonly fault:'none'|'release'|'socket'|'both';
 constructor(fault:'none'|'release'|'socket'|'both'){super();this.fault=fault;}
 async query(sql:string){this.statements.push(sql);return {command:sql==='rollback'?'ROLLBACK':'COMMIT'};}
 release(){
  if(this.fault==='socket'||this.fault==='both')this.emit('error',this.socketError);
  if(this.fault==='release'||this.fault==='both')throw this.releaseError;
 }
}
function contains(root:unknown,target:unknown):boolean{
 const seen=new Set<unknown>();
 function visit(value:unknown):boolean{
  if(value===target)return true;
  if(value===null||(typeof value!=='object'&&typeof value!=='function')||seen.has(value))return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key=>{
   const d=Object.getOwnPropertyDescriptor(value,key);return !!d&&'value' in d&&visit(d.value);
  });
 }
 return visit(root);
}

for(const fault of ['none','release','socket','both'] as const){
 test(`explicit uncertain failure remains uncertain after rollback with ${fault} cleanup`,async()=>{
  const client=new Client(fault),timeout=Error('synthetic timeout'),first=Error('earlier failure');
  await assert.rejects(postgresTransaction(client as unknown as PoolClient,async tx=>{
   tx.fail(first);
   (tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void)(timeout,{outcome:'uncertain'});
   return 1;
  }),error=>{
   assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
   assert.equal(Object.hasOwn(error as object,'commitCommandTag'),false);
   assert.ok(contains(error,first));assert.ok(contains(error,timeout));
   if(fault==='release'||fault==='both')assert.ok(contains(error,client.releaseError));
   if(fault==='socket'||fault==='both')assert.ok(contains(error,client.socketError));
   return true;
  });
  assert.deepEqual(client.statements,['rollback']);
 });
}

test('an ordinary single poison retains its original identity after clean rollback',async()=>{
 const client=new Client('none'),error=Error('ordinary poison');
 await assert.rejects(postgresTransaction(client as unknown as PoolClient,async tx=>{tx.fail(error);return 1;}),found=>found===error);
 assert.deepEqual(client.statements,['rollback']);
});

test('uncertainty signaled during rollback retains both causes',async()=>{
 let entered!:()=>void,finish!:()=>void;
 const started=new Promise<void>(resolve=>{entered=resolve;});
 const gate=new Promise<void>(resolve=>{finish=resolve;});
 class DelayedClient extends Client {
  override async query(sql:string){this.statements.push(sql);entered();await gate;return {command:'ROLLBACK'};}
 }
 const client=new DelayedClient('none'),first=Error('first failure'),timeout=Error('later timeout');
 let signal:((error:unknown,options:{outcome:'uncertain'})=>void)|undefined;
 const operation=postgresTransaction(client as unknown as PoolClient,async tx=>{
  signal=tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void;
  tx.fail(first);return 1;
 });
 await started;assert.ok(signal);signal(timeout,{outcome:'uncertain'});finish();
 await assert.rejects(operation,error=>{
  assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
  assert.ok(contains(error,first));assert.ok(contains(error,timeout));return true;
 });
 assert.deepEqual(client.statements,['rollback']);
});

test('uncertainty signaled during release retains both causes',async()=>{
 class ReleaseClient extends Client {
  onRelease:()=>void=()=>{};
  override release(){this.onRelease();super.release();}
 }
 const client=new ReleaseClient('none'),first=Error('first failure'),timeout=Error('later timeout');
 await assert.rejects(postgresTransaction(client as unknown as PoolClient,async tx=>{
  client.onRelease=()=>{(tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void)(timeout,{outcome:'uncertain'});};
  tx.fail(first);return 1;
 }),error=>{
  assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
  assert.ok(contains(error,first));assert.ok(contains(error,timeout));return true;
 });
 assert.deepEqual(client.statements,['rollback']);
});

test('a first uncertainty signal during rollback retains the original work failure',async()=>{
 let entered!:()=>void,finish!:()=>void;
 const started=new Promise<void>(resolve=>{entered=resolve;});
 const gate=new Promise<void>(resolve=>{finish=resolve;});
 class DelayedClient extends Client {
  override async query(sql:string){this.statements.push(sql);entered();await gate;return {command:'ROLLBACK'};}
 }
 const client=new DelayedClient('none'),work=Error('work failure'),timeout=Error('first late timeout');
 let signal:((error:unknown,options:{outcome:'uncertain'})=>void)|undefined;
 const operation=postgresTransaction(client as unknown as PoolClient,async tx=>{
  signal=tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void;throw work;
 });
 await started;assert.ok(signal);signal(timeout,{outcome:'uncertain'});finish();
 await assert.rejects(operation,error=>{
  assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
  assert.ok(contains(error,work));assert.ok(contains(error,timeout));return true;
 });
});

test('a first uncertainty signal during release retains the original work failure',async()=>{
 class ReleaseClient extends Client {
  onRelease:()=>void=()=>{};
  override release(){this.onRelease();super.release();}
 }
 const client=new ReleaseClient('none'),work=Error('work failure'),timeout=Error('first late timeout');
 await assert.rejects(postgresTransaction(client as unknown as PoolClient,async tx=>{
  client.onRelease=()=>{(tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void)(timeout,{outcome:'uncertain'});};
  throw work;
 }),error=>{
  assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
  assert.ok(contains(error,work));assert.ok(contains(error,timeout));return true;
 });
});

test('an ordinary NaN poison retains its value after clean rollback',async()=>{
 const client=new Client('none');let caught=false;
 try{await postgresTransaction(client as unknown as PoolClient,async tx=>{tx.fail(NaN);return 1;});}
 catch(error){caught=true;assert.equal(Number.isNaN(error),true);}
 assert.equal(caught,true);assert.deepEqual(client.statements,['rollback']);
});

test('a first late ordinary poison identical to the work failure preserves identity',async()=>{
 let entered!:()=>void,finish!:()=>void;
 const started=new Promise<void>(resolve=>{entered=resolve;});
 const gate=new Promise<void>(resolve=>{finish=resolve;});
 class DelayedClient extends Client {
  override async query(sql:string){this.statements.push(sql);entered();await gate;return {command:'ROLLBACK'};}
 }
 const client=new DelayedClient('none'),work=Error('same work and poison');
 let signal:((error:unknown)=>void)|undefined;
 const operation=postgresTransaction(client as unknown as PoolClient,async tx=>{signal=tx.fail;throw work;});
 await started;assert.ok(signal);signal(work);finish();
 await assert.rejects(operation,error=>error===work);
});

test('explicit late uncertainty takes precedence over a COMMIT ROLLBACK tag',async()=>{
 let entered!:()=>void,finish!:()=>void;
 const started=new Promise<void>(resolve=>{entered=resolve;});
 const gate=new Promise<void>(resolve=>{finish=resolve;});
 class RollbackTagClient extends Client {
  override async query(sql:string){
   this.statements.push(sql);
   if(sql==='commit')return {command:'ROLLBACK'};
   entered();await gate;return {command:'ROLLBACK'};
  }
 }
 const client=new RollbackTagClient('none'),timeout=Error('late unknown');
 let signal:((error:unknown,options:{outcome:'uncertain'})=>void)|undefined;
 const operation=postgresTransaction(client as unknown as PoolClient,async tx=>{
  signal=tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void;return 1;
 });
 await started;assert.ok(signal);signal(timeout,{outcome:'uncertain'});finish();
 await assert.rejects(operation,error=>{
  assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
  assert.equal((error as {commitCommandTag?:unknown}).commitCommandTag,'ROLLBACK');
  assert.equal(Object.keys(error as object).includes('commitCommandTag'),false);
  assert.ok(contains(error,timeout));return true;
 });
 assert.deepEqual(client.statements,['commit','rollback']);
});

for(const tag of [undefined,'UNKNOWN'] as const){
 test(`uncertainty with ${String(tag)} COMMIT tag does not invent an acknowledgement`,async()=>{
  const timeout=Error('late unknown');let signal:((error:unknown,options:{outcome:'uncertain'})=>void)|undefined;
  class UnknownTagClient extends EventEmitter {
   statements:string[]=[];
   async query(sql:string){
    this.statements.push(sql);
    if(sql==='commit'){assert.ok(signal);signal(timeout,{outcome:'uncertain'});return {command:tag};}
    return {command:'ROLLBACK'};
   }
   release(){}
  }
  const client=new UnknownTagClient();
  await assert.rejects(postgresTransaction(client as unknown as PoolClient,async tx=>{
   signal=tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void;return 1;
  }),error=>{
   assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
   assert.equal(Object.hasOwn(error as object,'commitCommandTag'),false);
   assert.ok(contains(error,timeout));return true;
  });
  assert.deepEqual(client.statements,['commit','rollback']);
 });
}

test('explicit uncertainty survives an unacknowledged outer rollback',async()=>{
 class BadRollbackClient extends Client {
  override async query(sql:string){this.statements.push(sql);return {command:'UNKNOWN'};}
 }
 const client=new BadRollbackClient('none'),timeout=Error('uncertain work');
 await assert.rejects(postgresTransaction(client as unknown as PoolClient,async tx=>{
  (tx.fail as (error:unknown,options:{outcome:'uncertain'})=>void)(timeout,{outcome:'uncertain'});return 1;
 }),error=>{
  assert.equal((error as {outcome?:unknown}).outcome,'uncertain');assert.ok(contains(error,timeout));
  assert.equal(Object.hasOwn(error as object,'commitCommandTag'),false);
  const causes=(error as {transactionErrors:unknown[]}).transactionErrors;
  assert.ok(causes.some(value=>value instanceof Error&&value.message==='Rollback did not return the expected command tag.'));
  return true;
 });
 assert.deepEqual(client.statements,['rollback']);
});
