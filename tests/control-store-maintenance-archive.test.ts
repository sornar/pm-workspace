import test from 'node:test';
import assert from 'node:assert/strict';
import {ControlledStore,stateFingerprint,type WriterControl,type ControlSession,type PendingWrite} from '../server/control-store.ts';
import {recordLogin} from '../server/login-history.ts';
import type {Activity,State} from '../src/domain/model.ts';
import {fixture,NOW} from './fixtures.ts';

const event=(id:string):Activity=>({id,actorId:'alice',action:'UPDATE_TASK',entityId:'task1',detail:id,createdAt:NOW,requestId:`request-${id}`,requestHash:`hash-${id}`,result:{id:'task1',version:1},changes:{}});
const state=(count:number):State=>({...fixture(),current:[],activity:Array.from({length:count},(_,i)=>event(`old-${i}`))});

class RecordingControl implements WriterControl {
 log:string[]=[];batches:Activity[][]=[];current:PendingWrite|null=null;prepared:PendingWrite|null=null;
 blocked=false;allowAuthenticationOnly=false;failBatch=0;available=true;
 async exclusive<T>(work:(session:ControlSession)=>Promise<T>):Promise<T>{
  const session:ControlSession={
   pending:async()=>this.current,
   prepare:async write=>{this.log.push('prepare');if(this.blocked&&!(this.allowAuthenticationOnly&&write.authenticationOnly))throw Error('READ_ONLY');assert.equal(this.current,null);this.current=structuredClone(write);this.prepared=structuredClone(write);},
   complete:async write=>{this.log.push('complete');assert.equal(this.current?.id,write.id);this.current=null;},
   reject:async id=>{this.log.push('reject');assert.equal(this.current?.id,id);this.current=null;},
   assertOwned:async()=>{this.log.push('owned');}
  };
  if(this.available)session.archive=async events=>{this.log.push('archive');this.batches.push(structuredClone(events));if(this.batches.length===this.failBatch)throw Error('archive uncertain');};
  return work(session);
 }
}
function setup(initial:State,control=new RecordingControl()){
 let stored=structuredClone(initial);let saves=0;let saved:State|null=null;
 const inner={load:async()=>structuredClone(stored),save:async(_before:State,after:State)=>{control.log.push('save');saves++;saved=structuredClone(after);stored=structuredClone(after);}};
 const store=new ControlledStore(inner,control);
 return {store,control,get saves(){return saves;},get saved(){return saved;}};
}
const save=(store:ControlledStore,before:State,after:State)=>store.withWriter(()=>store.save(before,after));

test('blocked gate at 1501 events does not archive or dispatch',async()=>{
 const before=state(1501),after=structuredClone(before),h=setup(before);h.control.blocked=true;
 await assert.rejects(save(h.store,before,after),/READ_ONLY/);
 assert.deepEqual(h.control.log,['prepare']);assert.equal(h.control.current,null);assert.equal(h.saves,0);assert.equal(h.control.batches.length,0);
});

test('prepares before batching old history, then verifies ownership and saves every new event',async()=>{
 const before=state(1501),after=structuredClone(before),added=Array.from({length:5},(_,i)=>event(`new-${i}`));after.activity.push(...added);
 const h=setup(before);await save(h.store,before,after);
 assert.deepEqual(h.control.log,['prepare','archive','archive','archive','archive','archive','archive','owned','save','complete']);
 assert.deepEqual(h.control.batches.map(batch=>batch.length),[100,100,100,100,100,6]);
 assert.deepEqual(h.control.batches.flat(),before.activity.slice(0,506));
 assert.ok(h.saved);assert.deepEqual(h.saved.activity,after.activity.slice(-1000));
 assert.deepEqual(h.control.prepared?.events,added);assert.equal(h.control.prepared?.expectedFingerprint,stateFingerprint(h.saved));
 assert.equal(h.saves,1);assert.equal(h.control.current,null);
});

test('verified login can rotate history during valid maintenance without losing its event',async()=>{
 const before=state(1501),after=recordLogin(before,before.members[0],NOW).state,h=setup(before);
 h.control.blocked=true;h.control.allowAuthenticationOnly=true;
 await save(h.store,before,after);
 assert.equal(h.control.log[0],'prepare');assert.equal(h.control.prepared?.authenticationOnly,true);
 assert.deepEqual(h.control.prepared?.events.map(item=>item.action),['LOGIN_SUCCESS']);
 assert.equal(h.control.batches.flat().length,502);assert.equal(h.saved?.activity.length,1000);
 assert.equal(h.saved?.activity.at(-1)?.action,'LOGIN_SUCCESS');assert.equal(h.control.current,null);
});

test('uncertain archive failure retains the barrier without downstream dispatch',async()=>{
 const before=state(1501),after=structuredClone(before),h=setup(before);after.activity.push(event('new-0'));h.control.failBatch=2;
 await assert.rejects(save(h.store,before,after),/archive uncertain/);
 assert.deepEqual(h.control.log,['prepare','archive','archive']);assert.ok(h.control.current);assert.equal(h.saves,0);
 await assert.rejects(h.store.withWriter(()=>h.store.load()),/WRITE_UNCERTAIN/);
 assert.ok(h.control.current);assert.equal(h.saves,0);assert.deepEqual(h.control.log,['prepare','archive','archive']);
});

test('invalid removed events and duplicate IDs fail before side effects',async()=>{
 const cases:{name:string;make:()=>[State,State]}[]=[
  {name:'changed removed event',make:()=>{const b=state(1501),a=structuredClone(b);a.activity[0].detail='changed';return [b,a];}},
  {name:'new removed event',make:()=>{const b=state(1501),a=structuredClone(b);a.activity.unshift(event('new-first'));return [b,a];}},
  {name:'duplicate ID in after',make:()=>{const b=state(1501),a=structuredClone(b);a.activity[1500].id=a.activity[0].id;return [b,a];}},
  {name:'duplicate ID in before',make:()=>{const b=state(1501);b.activity[1].id=b.activity[0].id;const a=structuredClone(b);return [b,a];}},
  {name:'too many new events to keep',make:()=>{const b=state(1501),a=structuredClone(b);a.activity.push(...Array.from({length:1001},(_,i)=>event(`new-${i}`)));return [b,a];}}
 ];
 for(const entry of cases){
  const [before,after]=entry.make(),h=setup(before);
  await assert.rejects(save(h.store,before,after),/ARCHIVE_INVALID/,entry.name);
  assert.deepEqual(h.control.log,[],entry.name);assert.equal(h.control.current,null,entry.name);assert.equal(h.saves,0,entry.name);
 }
});

test('rotation without archive capability fails before preparation',async()=>{
 const before=state(1501),h=setup(before);h.control.available=false;
 await assert.rejects(save(h.store,before,structuredClone(before)),/ARCHIVE_REQUIRED/);
 assert.deepEqual(h.control.log,[]);assert.equal(h.saves,0);assert.equal(h.control.current,null);
});

test('non-rotation prepares, verifies ownership and saves normally',async()=>{
 const before=state(2),after=structuredClone(before),added=event('new-0');after.activity.push(added);const h=setup(before);
 await save(h.store,before,after);
 assert.deepEqual(h.control.log,['prepare','owned','save','complete']);assert.equal(h.control.batches.length,0);
 assert.deepEqual(h.saved,after);assert.deepEqual(h.control.prepared?.events,[added]);assert.equal(h.control.prepared?.expectedFingerprint,stateFingerprint(after));assert.equal(h.control.current,null);
});
