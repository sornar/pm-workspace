import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import type {Pool} from 'pg';
import {PostgresGuardedOutbox,type GuardedOutboxLease} from '../server/guarded-outbox.ts';

const status=(command:string,rows:unknown[]=[])=>({command,rows});

class Connection extends EventEmitter {
 private readonly commands:string[];
 private readonly failOn?:string;
 private readonly allowed:boolean;
 constructor(commands:string[],failOn?:string,allowed=true){
  super();this.commands=commands;this.failOn=failOn;this.allowed=allowed;
 }
 async query(query:string){
  this.commands.push(query);
  if(query===this.failOn)throw new Error('synthetic acknowledgement loss');
  if(query.includes(' as allowed'))return status('SELECT',[{allowed:this.allowed}]);
  return status(query.toUpperCase());
 }
 release(){this.commands.push('release');}
}

function worker(connections:Connection[]){
 const writer={async connect(){assert.ok(connections.length);return connections.shift()!;}};
 return new PostgresGuardedOutbox(writer as unknown as Pick<Pool,'connect'>,'synthetic-workspace');
}

const lease:GuardedOutboxLease={eventId:'evt_fixture',leaseToken:'4007ae58-92da-4b51-85e5-207c2d0b87d5',endpoint:null,row:{
 id:'out_fixture',endpointId:'endpoint_fixture',occurrenceId:'occ_fixture',effectIndex:0,eventType:'pm.automation.matched',
 payload:{id:'evt_fixture'},status:'PENDING',attempts:0,nextAttemptAt:'2026-12-02T00:00:00.000Z',leaseToken:null,leaseExpiresAt:null,
 lastStatus:null,lastErrorCode:null,createdAt:'2026-12-02T00:00:00.000Z',deliveredAt:null,
}};

test('outbox handoff positively commits the arm, starts under the latch and releases before the remote reply',async()=>{
 const trace:string[]=[],outbox=worker([new Connection(trace),new Connection(trace)]);
 let respond!:(response:number)=>void;
 const remote=new Promise<number>(resolve=>{respond=resolve;});
 const handoff=await outbox.handoff(lease,()=>{trace.push('start transport');return remote;});
 const arm=trace.findIndex(line=>line.includes('pm_cutover.arm_outbox'));
 const begin=trace.findIndex(line=>line.includes('pm_cutover.begin_outbox'));
 const start=trace.indexOf('start transport');
 assert.ok(arm<trace.indexOf('commit')&&trace.indexOf('commit')<begin);
 assert.ok(begin<start&&start<trace.lastIndexOf('commit'));
 assert.equal(trace.at(-1),'release');
 respond(204);
 assert.deepEqual(await handoff.completion,{status:'fulfilled',value:204});
});

test('outbox never starts transport after an uncertain arm acknowledgement or denied latch',async()=>{
 const unknownArm:string[]=[],closed:string[]=[];
 const uncertain=worker([new Connection(unknownArm,'commit')]);
 const latched=worker([new Connection(closed),new Connection(closed,undefined,false)]);
 let starts=0;
 const start=async()=>{starts++;return 204;};
 await assert.rejects(uncertain.handoff(lease,start),{code:'WRITE_CUTOVER_HELD'});
 await assert.rejects(latched.handoff(lease,start),{code:'WRITE_CUTOVER_HELD'});
 assert.equal(starts,0);
 assert.equal(unknownArm.some(line=>line.includes('pm_cutover.begin_outbox')),false);
});

test('outbox contains a lost handoff commit and does not replay or leak a late transport rejection',async()=>{
 const trace:string[]=[],outbox=worker([new Connection(trace),new Connection(trace,'commit')]);
 let failReply!:(error:Error)=>void;
 const remote=new Promise<number>((_resolve,reject)=>{failReply=reject;});
 let starts=0;
 await assert.rejects(outbox.handoff(lease,()=>{starts++;return remote;}),{code:'WRITE_CUTOVER_HELD'});
 failReply(new Error('synthetic receiver closed the socket'));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(starts,1);
 assert.equal(trace.filter(line=>line.includes('pm_cutover.arm_outbox')).length,1);
 assert.equal(trace.filter(line=>line.includes('pm_cutover.begin_outbox')).length,1);
 assert.equal(trace.some(line=>line.includes('pm_cutover.finish_outbox')),false);
});
