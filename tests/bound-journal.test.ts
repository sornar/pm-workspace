import test from 'node:test';
import assert from 'node:assert/strict';
import {createBoundJournal} from '../src/lib/bound-recovery-journal.ts';
import {recoverySidecarKey} from '../src/lib/recovery-journal.ts';

type Envelope={requestId:string;command:{type:string;value:number}};
const original:Envelope={requestId:'request-001',command:{type:'SAVE',value:1}};
const receipt={status:'completed',actorId:'alice',workspaceId:'workspace',requestId:'request-001',commandHash:'a'.repeat(64)};
function storage(){
 const values=new Map<string,string>();
 return {values,getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
}
function parse(value:unknown):Envelope {
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('bad envelope');
 const row=value as Partial<Envelope>;
 if(typeof row.requestId!=='string'||!row.command||typeof row.command.value!=='number'||typeof row.command.type!=='string')throw Error('bad envelope');
 return structuredClone(row as Envelope);
}
const key='owner:alice',sideKey=recoverySidecarKey(key);

test('pending request is durable and settlement permits the next request',()=>{
 const data=storage(),journal=createBoundJournal(data,key,parse);
 journal.persist(original);assert.deepEqual(journal.read(),original);
 assert.deepEqual(JSON.parse(data.getItem(key)!),original);
 assert.equal(JSON.parse(data.getItem(sideKey)!).state,'pending');
 journal.settle(original,receipt);assert.equal(journal.read(),null);
 assert.equal(data.getItem(key),null);assert.equal(JSON.parse(data.getItem(sideKey)!).state,'settled');
 journal.persist({...original,requestId:'request-002'});assert.equal(journal.read()?.requestId,'request-002');
});

test('both marker-only legacy states remain unresolved',()=>{
 for(const state of ['first-rejected','shape-acknowledged']){
  const data=storage();data.setItem(sideKey,JSON.stringify({version:2,state,requestId:'lost-001'}));
  const journal=createBoundJournal(data,key,parse);
  assert.throws(()=>journal.read());assert.throws(()=>journal.adopt());assert.throws(()=>journal.persist(original));assert.throws(()=>journal.settle(original,receipt));
  assert.equal(data.getItem(sideKey),JSON.stringify({version:2,state,requestId:'lost-001'}));
 }
});

test('legacy pending is adopted and independently persisted before retry',()=>{
 for(const copies of ['primary','side','both'] as const){
  const data=storage();
  if(copies!=='side')data.setItem(key,JSON.stringify(original));
  if(copies!=='primary')data.setItem(sideKey,JSON.stringify({version:2,state:'pending',envelope:original}));
  const journal=createBoundJournal(data,key,parse);
  assert.deepEqual(journal.adopt(),original);assert.deepEqual(journal.read(),original);
  assert.equal(JSON.parse(data.getItem(sideKey)!).version,3);assert.deepEqual(JSON.parse(data.getItem(key)!),original);
  journal.settle(original,receipt);assert.equal(journal.read(),null);
 }
});

test('same request ID with a different command or mismatched receipt cannot settle',()=>{
 const data=storage(),journal=createBoundJournal(data,key,parse);journal.persist(original);
 const changed={...original,command:{...original.command,value:2}};
 assert.throws(()=>journal.persist(changed));assert.throws(()=>journal.settle(changed,receipt));
 assert.throws(()=>journal.settle(original,{...receipt,requestId:'other'}));
 assert.deepEqual(journal.read(),original);
});

test('failed primary removal or settlement storage retains a blocking pending copy',()=>{
 for(const mode of ['remove','settlement'] as const){
  const data=storage(),journal=createBoundJournal(data,key,parse);journal.persist(original);
  if(mode==='remove')data.removeItem=()=>{};
  if(mode==='settlement'){
   const write=data.setItem;data.setItem=(name,value)=>{if(name===sideKey&&JSON.parse(value).state==='settled')throw Error('denied');write(name,value);};
  }
  assert.throws(()=>journal.settle(original,receipt));assert.deepEqual(journal.read(),original);
  assert.throws(()=>journal.persist({...original,requestId:'new-001'}));
 }
});

test('corrupt settled data and primary alongside settled evidence fail closed',()=>{
 const data=storage(),journal=createBoundJournal(data,key,parse);journal.persist(original);journal.settle(original,receipt);
 data.setItem(key,JSON.stringify(original));assert.throws(()=>journal.read());
 data.removeItem(key);data.setItem(sideKey,JSON.stringify({version:3,state:'settled',envelopeJSON:JSON.stringify(original),receipt:{}}));
 assert.throws(()=>journal.read());assert.throws(()=>journal.persist(original));
});

test('settlement detects a sidecar replaced during primary removal',()=>{
 const data=storage(),journal=createBoundJournal(data,key,parse);journal.persist(original);
 const other={...original,requestId:'request-002'};
 const replacement=JSON.stringify({version:3,state:'pending',envelopeJSON:JSON.stringify(other)});
 data.removeItem=(name)=>{data.values.delete(name);data.values.set(sideKey,replacement);};
 assert.throws(()=>journal.settle(original,receipt));
 assert.equal(data.getItem(sideKey),replacement);
 assert.equal(journal.read()?.requestId,'request-002');
});

test('persist and legacy adoption do not overwrite a newly appeared primary',()=>{
 for(const mode of ['persist','adopt'] as const){
  const data=storage(),other={...original,requestId:'request-002'},otherJSON=JSON.stringify(other);
  if(mode==='adopt')data.setItem(sideKey,JSON.stringify({version:2,state:'pending',envelope:original}));
  const write=data.setItem;
  data.setItem=(name,value)=>{
   write(name,value);
   if(name===sideKey&&JSON.parse(value).version===3)data.values.set(key,otherJSON);
  };
  const journal=createBoundJournal(data,key,parse);
  assert.throws(()=>mode==='persist'?journal.persist(original):journal.adopt());
  assert.equal(data.getItem(key),otherJSON);
  assert.throws(()=>journal.read());
 }
});

test('a reconstructed journal requires its stored settlement to be revalidated before a new request',()=>{
 const data=storage(),first=createBoundJournal(data,key,parse);first.persist(original);first.settle(original,receipt);
 const restored=createBoundJournal(data,key,parse),next={...original,requestId:'request-002'};
 assert.throws(()=>restored.persist(next));
 const stored=restored.settlement();assert.ok(stored);
 assert.deepEqual(stored.envelope,original);assert.deepEqual(stored.receipt,receipt);
 assert.throws(()=>restored.confirmSettlement('wrong-stamp'));
 restored.confirmSettlement(stored.stamp);restored.persist(next);assert.deepEqual(restored.read(),next);
});

test('a settlement changed after verification cannot authorize another request',()=>{
 const data=storage(),first=createBoundJournal(data,key,parse);first.persist(original);first.settle(original,receipt);
 const restored=createBoundJournal(data,key,parse),stored=restored.settlement();assert.ok(stored);
 restored.confirmSettlement(stored.stamp);
 const changed=JSON.parse(data.getItem(sideKey)!);changed.receipt.commandHash='b'.repeat(64);data.setItem(sideKey,JSON.stringify(changed));
 assert.throws(()=>restored.persist({...original,requestId:'request-002'}));
});
