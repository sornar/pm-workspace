import test from 'node:test';
import assert from 'node:assert/strict';
import {createDraftOwnerVault} from '../src/components/workspace/draft-owner-vault.ts';

const owner={scope:'synthetic-workspace',actorId:'synthetic-owner'};
const task={...owner,kind:'task' as const,draftId:'synthetic-task'};
const effort={...owner,kind:'task-effort' as const,draftId:'synthetic-task'};
const key=(kind:string)=>`pm-owned-draft:v2:${owner.scope}:${owner.actorId}:${kind}:synthetic-task`;
class StorageStub{
 values=new Map<string,string>();failKey='';denyRead=false;failReadAfterRemove=false;
 getItem(k:string){if(this.denyRead)throw Error('read denied');return this.values.get(k)??null;}
 setItem(k:string,value:string){this.values.set(k,value);}
 removeItem(k:string){if(k===this.failKey)throw Error('remove denied');this.values.delete(k);if(this.failReadAfterRemove)this.denyRead=true;}
}
function setup(){const storage=new StorageStub(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(owner);const a=vault.bind(task),b=vault.bind(effort);assert.ok(a&&b);vault.read(a);vault.read(b);vault.capture(a,{fields:'task input'});vault.capture(b,{fields:'effort input'});return {storage,vault,a,b};}

test('failed second deletion retains both page snapshots and permits an explicit retry',()=>{
 const {storage,vault,a,b}=setup();storage.failKey=key('task-effort');const result=vault.discardMany([a,b]);
 assert.notEqual(result.status,'empty');assert.equal(storage.values.has(key('task')),false);assert.equal(storage.values.has(key('task-effort')),true);
 assert.deepEqual(vault.read(a).value,{fields:'task input'});assert.deepEqual(vault.read(b).value,{fields:'effort input'});assert.equal(vault.hasVolatile(),true);
 storage.failKey='';assert.equal(vault.discardMany([a,b]).status,'empty');assert.equal(storage.values.size,0);assert.equal(vault.hasVolatile(),false);
});

test('unreadable and independently changed stored copies block all deletions',()=>{
 const {storage,vault,a,b}=setup(),original=storage.values.get(key('task'));storage.denyRead=true;
 assert.notEqual(vault.discardMany([a,b]).status,'empty');assert.equal(storage.values.get(key('task')),original);
 storage.denyRead=false;storage.values.set(key('task-effort'),'opaque independently changed bytes');
 assert.equal(vault.discardMany([a,b]).status,'conflict');assert.equal(storage.values.get(key('task')),original);assert.equal(storage.values.get(key('task-effort')),'opaque independently changed bytes');
});

test('unverified readback preserves page data and never claims full discard',()=>{
 const {storage,vault,a,b}=setup();storage.failReadAfterRemove=true;
 assert.notEqual(vault.discardMany([a,b]).status,'empty');assert.equal(vault.hasVolatile(),true);storage.denyRead=false;
 assert.deepEqual(vault.read(a).value,{fields:'task input'});assert.equal(storage.values.has(key('task-effort')),true);
 storage.failReadAfterRemove=false;assert.equal(vault.discardMany([a,b]).status,'empty');assert.equal(storage.values.size,0);
});

test('a new copy after an unverified deletion remains untouched and requires review',()=>{
 const {storage,vault,a,b}=setup();storage.failReadAfterRemove=true;assert.notEqual(vault.discardMany([a,b]).status,'empty');
 storage.denyRead=false;storage.failReadAfterRemove=false;storage.values.set(key('task'),'independently replaced');
 assert.equal(vault.discardMany([a,b]).status,'conflict');assert.equal(storage.values.get(key('task')),'independently replaced');assert.equal(storage.values.has(key('task-effort')),true);
});

test('a memory-only selection cannot silently discard opaque stored bytes',()=>{
 const storage=new StorageStub(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(owner);const a=vault.bind(task);assert.ok(a);vault.read(a);
 storage.values.set(key('task'),'opaque bytes');assert.equal(vault.capture(a,{fields:'memory'}).status,'conflict');assert.equal(vault.resolve(a,'memory').status,'volatile');
 assert.notEqual(vault.discardMany([a]).status,'empty');assert.equal(storage.values.get(key('task')),'opaque bytes');assert.deepEqual(vault.read(a).value,{fields:'memory'});
 storage.values.delete(key('task'));assert.equal(vault.discardMany([a]).status,'empty');assert.equal(vault.hasVolatile(),false);
});

test('protected attempts and stale owner leases cannot be discarded',()=>{
 const {storage,vault,a,b}=setup();vault.capture(b,{fields:'effort',attempt:{requestId:'original'}});const snapshot=[...storage.values];
 const canDiscard=(value:unknown)=>!value||typeof value!=='object'||!('attempt' in value)||!(value as {attempt?:unknown}).attempt;
 const protectedResult=vault.discardMany([a,b],canDiscard);assert.notEqual(protectedResult.status,'empty');assert.deepEqual([...storage.values],snapshot);
 vault.setOwner({scope:owner.scope,actorId:'another-owner'});assert.equal(vault.discardMany([a,b],canDiscard).status,'forbidden');assert.deepEqual([...storage.values],snapshot);
});

test('an owner change during a partial discard stops further deletion and preserves page snapshots',()=>{
 const {storage,vault,a,b}=setup(),remove=storage.removeItem.bind(storage);
 storage.removeItem=(k:string)=>{remove(k);vault.setOwner({scope:owner.scope,actorId:'other-owner'});};
 const result=vault.discardMany([a,b]);assert.equal(result.status,'forbidden');assert.equal(result.value,undefined);assert.equal(storage.values.has(key('task-effort')),true);
 vault.setOwner(owner);const rebound=vault.bind(task);assert.ok(rebound);assert.deepEqual(vault.read(rebound).value,{fields:'task input'});
});

test('after failed removal the current baseline can be retained without touching stored bytes',()=>{
 const {storage,vault,a}=setup();const before=storage.values.get(key('task'));storage.failKey=key('task');assert.notEqual(vault.discardMany([a]).status,'empty');
 let writes=0;const write=storage.setItem.bind(storage),remove=storage.removeItem.bind(storage);storage.setItem=(k,v)=>{writes++;write(k,v);};storage.removeItem=k=>{writes++;remove(k);};
 assert.equal(vault.retainVolatile(a,{fields:''}).status,'volatile');assert.equal(writes,0);assert.equal(storage.values.get(key('task')),before);assert.deepEqual(vault.read(a).value,{fields:''});assert.equal(vault.hasVolatile(),true);
 vault.setOwner({scope:owner.scope,actorId:'other-owner'});assert.equal(vault.retainVolatile(a,{fields:'wrong owner'}).status,'forbidden');assert.equal(writes,0);assert.equal(storage.values.get(key('task')),before);
});

test('retaining a reverted value does not overwrite an independently changed copy',()=>{
 const {storage,vault,a}=setup();storage.values.set(key('task'),'opaque independently changed bytes');
 assert.equal(vault.discardMany([a]).status,'conflict');assert.equal(vault.retainVolatile(a,{fields:''}).status,'volatile');const current=vault.read(a);
 assert.equal(current.status,'conflict');assert.deepEqual(current.value,{fields:''});assert.equal(storage.values.get(key('task')),'opaque independently changed bytes');
});
