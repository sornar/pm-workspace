import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';

const implementation=new URL('../src/components/workspace/draft-owner-vault.ts',import.meta.url);
async function api(){assert.ok(existsSync(implementation),'owner-scoped draft vault must exist');return import(implementation.href);}

class MemoryStorage{
 values=new Map<string,string>();denyRead=false;denyWrite=false;denyRemove=false;denyReadback=false;private wrote=false;
 getItem(key:string){if(this.denyRead||(this.denyReadback&&this.wrote))throw Error('read unavailable');return this.values.get(key)??null;}
 setItem(key:string,value:string){if(this.denyWrite)throw Error('write unavailable');this.values.set(key,String(value));this.wrote=true;}
 removeItem(key:string){if(this.denyRemove)throw Error('remove unavailable');this.values.delete(key);}
}
const ownerA={scope:'workspace:one',actorId:'actor A'},ownerB={scope:'workspace:one',actorId:'actor B'};
const taskA={...ownerA,kind:'task' as const,draftId:'new:'},taskB={...ownerB,kind:'task' as const,draftId:'new:'};
const projectA={...ownerA,kind:'project' as const,draftId:'new'};
const key=(id:typeof taskA|typeof projectA)=>`pm-owned-draft:v2:${encodeURIComponent(id.scope)}:${encodeURIComponent(id.actorId)}:${id.kind}:${encodeURIComponent(id.draftId)}`;
const envelope=(id:typeof taskA|typeof projectA,payload:unknown)=>JSON.stringify({format:'smartkpi.owner-draft.v2',identity:id,payload});

test('owner epochs fence stale handles and isolate same-document actors',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);
 vault.setOwner(ownerA);const a=vault.bind(taskA);assert.ok(a);assert.equal(vault.capture(a,{title:'A only'}).status,'ready');
 assert.equal(typeof vault.isActive,'function');assert.equal(vault.isActive(a),true);
 assert.ok(Object.isFrozen(a)&&Object.isFrozen(a.identity));assert.equal(vault.read({identity:{...taskA},epoch:a.epoch}).status,'forbidden');
 assert.ok(storage.values.has(key(taskA)));vault.setOwner(ownerA);assert.equal(vault.read(a).status,'ready');
 vault.setOwner(ownerB);assert.equal(vault.isActive(a),false);assert.equal(vault.read(a).status,'forbidden');assert.equal(vault.capture(a,{title:'wrong'}).status,'forbidden');assert.equal(vault.discard(a).status,'forbidden');
 const b=vault.bind(taskB);assert.ok(b);assert.equal(vault.read(b).status,'empty');assert.equal(vault.capture(b,{title:'B only'}).status,'ready');
 vault.setOwner(ownerA);assert.equal(vault.read(a).status,'forbidden');const a2=vault.bind(taskA);assert.ok(a2);assert.deepEqual(vault.read(a2).value,{title:'A only'});
});

test('unverified legacy records remain byte-for-byte opaque when new drafts are written and discarded',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),legacy='pm-project-draft:workspace:one:actor A:new',raw='{"fields":{"title":"unverified old"},"version":0}';
 storage.values.set(legacy,raw);const vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(projectA);assert.ok(lease);
 assert.equal(vault.legacyPresence(lease).status,'held');assert.equal(vault.read(lease).status,'empty');
 assert.equal(vault.capture(lease,{title:'new guarded'}).status,'ready');assert.equal(storage.values.get(legacy),raw);
 assert.equal(vault.discard(lease).status,'empty');assert.equal(storage.values.get(legacy),raw);
});

test('failed storage writes retain separate owner snapshots while another actor continues',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage();storage.denyWrite=true;const vault=createDraftOwnerVault(()=>storage);
 vault.setOwner(ownerA);const a=vault.bind(taskA);assert.ok(a);assert.equal(vault.capture(a,{title:'A volatile'}).status,'volatile');assert.equal(vault.hasVolatile(),true);
 vault.setOwner(ownerB);const b=vault.bind(taskB);assert.ok(b);assert.equal(vault.read(a).status,'forbidden');assert.equal(vault.capture(b,{title:'B volatile'}).status,'volatile');
 vault.setOwner(ownerA);const a2=vault.bind(taskA);assert.ok(a2);assert.deepEqual(vault.read(a2).value,{title:'A volatile'});assert.equal(storage.values.size,0);
 vault.setOwner(ownerB);const b2=vault.bind(taskB);assert.ok(b2);assert.deepEqual(vault.read(b2).value,{title:'B volatile'});
});

test('a previously unreadable stored v2 draft is not overwritten when storage returns',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),stored=envelope(taskA,{title:'stored'});storage.values.set(key(taskA),stored);storage.denyRead=true;
 const vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.capture(lease,{title:'memory'}).status,'volatile');storage.denyRead=false;
 const result=vault.read(lease);assert.equal(result.status,'conflict');assert.equal(storage.values.get(key(taskA)),stored);
 assert.deepEqual(result.value,{title:'memory'});assert.equal(vault.hasVolatile(),true);
});

test('an existing guarded draft cannot be overwritten or deleted before the owner reads it',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),original=envelope(taskA,{title:'existing'});storage.values.set(key(taskA),original);
 const vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.capture(lease,{title:'new input'}).status,'conflict');assert.equal(storage.values.get(key(taskA)),original);
 assert.equal(vault.resolve(lease,'stored').status,'ready');assert.deepEqual(vault.read(lease).value,{title:'existing'});
 const second=createDraftOwnerVault(()=>storage);second.setOwner(ownerA);const other=second.bind(taskA);assert.ok(other);
 assert.equal(second.discard(other).status,'conflict');assert.equal(storage.values.get(key(taskA)),original);
});

test('a valid same-owner conflict needs an explicit choice and rechecks the stored value',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.read(lease).status,'empty');const first=envelope(taskA,{title:'external one'});storage.values.set(key(taskA),first);
 assert.equal(vault.capture(lease,{title:'local'}).status,'conflict');assert.equal(storage.values.get(key(taskA)),first);
 const second=envelope(taskA,{title:'external two'});storage.values.set(key(taskA),second);
 assert.equal(vault.resolve(lease,'memory').status,'conflict');assert.equal(storage.values.get(key(taskA)),second);
 assert.equal(vault.resolve(lease,'memory').status,'ready');assert.deepEqual(vault.read(lease).value,{title:'local'});
});

test('the matching owner can explicitly keep a valid stored copy without exposing it to another actor',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const a=vault.bind(taskA);assert.ok(a);
 assert.equal(vault.read(a).status,'empty');const external=envelope(taskA,{title:'stored A'});storage.values.set(key(taskA),external);
 assert.equal(vault.capture(a,{title:'memory A'}).status,'conflict');vault.setOwner(ownerB);assert.equal(vault.resolve(a,'stored').status,'forbidden');
 vault.setOwner(ownerA);const a2=vault.bind(taskA);assert.ok(a2);assert.equal(vault.read(a2).status,'conflict');
 const resolved=vault.resolve(a2,'stored');assert.equal(resolved.status,'ready');assert.deepEqual(resolved.value,{title:'stored A'});assert.equal(storage.values.get(key(taskA)),external);
});

test('malformed or mismatched owner envelopes are never exposed or overwritten',async()=>{
 const {createDraftOwnerVault}=await api();
 for(const raw of ['not json',envelope({...taskA,actorId:'other'},{title:'other secret'})]){
  const storage=new MemoryStorage();storage.values.set(key(taskA),raw);const vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
  const read=vault.read(lease);assert.equal(read.status,'conflict');assert.equal(read.value,undefined);
  assert.equal(vault.capture(lease,{title:'my input'}).status,'conflict');assert.equal(storage.values.get(key(taskA)),raw);
  const held=vault.resolve(lease,'memory');assert.equal(held.status,'volatile');assert.deepEqual(held.value,{title:'my input'});assert.equal(held.safeWithoutPersistence,false);assert.equal(storage.values.get(key(taskA)),raw);
 }
});

test('an owner-matching envelope with an invalid editor payload stays quarantined',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),raw=envelope(taskA,{invalid:'payload'});storage.values.set(key(taskA),raw);
 const vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.read(lease).status,'ready');assert.equal(typeof vault.rejectStored,'function');assert.equal(vault.rejectStored(lease).status,'conflict');
 assert.equal(vault.capture(lease,{title:'new input'}).status,'conflict');assert.equal(vault.resolve(lease,'memory').status,'conflict');assert.equal(storage.values.get(key(taskA)),raw);
});

test('choosing a corrupt stored editor payload cannot destroy the valid memory copy',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.read(lease).status,'empty');const corrupt=envelope(taskA,{invalid:'fields'});storage.values.set(key(taskA),corrupt);
 assert.equal(vault.capture(lease,{title:'unsaved owner input'}).status,'conflict');
 const resolved=vault.resolve(lease,'stored',(value:unknown)=>!!value&&typeof value==='object'&&typeof (value as {title?:unknown}).title==='string');
 assert.equal(resolved.status,'conflict');assert.equal(resolved.storedAvailable,false);assert.deepEqual(resolved.value,{title:'unsaved owner input'});
 assert.equal(storage.values.get(key(taskA)),corrupt);assert.equal(vault.hasVolatile(),true);
 const held=vault.resolve(lease,'memory',(value:unknown)=>!!value&&typeof value==='object'&&typeof (value as {title?:unknown}).title==='string');assert.equal(held.status,'volatile');assert.deepEqual(held.value,{title:'unsaved owner input'});assert.equal(held.safeWithoutPersistence,false);
 assert.equal(vault.capture(lease,{title:'updated memory only'}).status,'volatile');assert.equal(storage.values.get(key(taskA)),corrupt);assert.deepEqual(vault.read(lease).value,{title:'updated memory only'});
 storage.values.delete(key(taskA));const recovered=vault.read(lease);assert.equal(recovered.status,'ready');assert.deepEqual(recovered.value,{title:'updated memory only'});assert.equal(storage.values.get(key(taskA)),envelope(taskA,{title:'updated memory only'}));
});

test('an incompatible valid stored attempt leaves memory selectable after a refused stored choice',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.read(lease).status,'empty');const external=envelope(taskA,{title:'stored B',request:'same-id',snapshot:'B'});storage.values.set(key(taskA),external);
 assert.equal(vault.capture(lease,{title:'memory A',request:'same-id',snapshot:'A'}).status,'conflict');const accepts=(value:unknown)=>!!value&&typeof value==='object'&&typeof (value as {title?:unknown}).title==='string';
 const refused=vault.resolve(lease,'stored',accepts,(value:unknown)=>(value as {snapshot:string}).snapshot==='A');assert.equal(refused.status,'conflict');assert.equal(refused.storedAvailable,false);assert.equal(refused.memoryAvailable,true);assert.equal(storage.values.get(key(taskA)),external);
 const resolved=vault.resolve(lease,'memory',accepts);assert.equal(resolved.status,'ready');assert.deepEqual(resolved.value,{title:'memory A',request:'same-id',snapshot:'A'});
});

test('discarding memory-only input never recreates independently removed corrupt bytes',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.read(lease).status,'empty');storage.values.set(key(taskA),'{bad');assert.equal(vault.capture(lease,{title:'memory'}).status,'conflict');assert.equal(vault.resolve(lease,'memory').status,'volatile');
 storage.values.delete(key(taskA));storage.denyReadback=true;assert.equal(vault.discard(lease).status,'empty');assert.equal(storage.values.has(key(taskA)),false);assert.equal(vault.hasVolatile(),false);
});

test('the matching owner can explicitly keep memory after an independent deletion',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.read(lease).status,'empty');assert.equal(vault.capture(lease,{title:'original'}).status,'ready');storage.values.delete(key(taskA));
 const conflict=vault.capture(lease,{title:'latest'});assert.equal(conflict.status,'conflict');assert.equal(conflict.storedAvailable,false);assert.equal(conflict.memoryAvailable,true);
 vault.setOwner(ownerB);assert.equal(vault.resolve(lease,'memory').status,'forbidden');vault.setOwner(ownerA);const returned=vault.bind(taskA);assert.ok(returned);assert.equal(vault.read(returned).memoryAvailable,true);
 assert.equal(vault.resolve(returned,'memory').status,'ready');assert.deepEqual(vault.read(returned).value,{title:'latest'});
});

test('a volatile submission can proceed only when a stale stored draft is known absent',async()=>{
 const {createDraftOwnerVault}=await api();
 const empty=new MemoryStorage(),first=createDraftOwnerVault(()=>empty);first.setOwner(ownerA);const a=first.bind(taskA);assert.ok(a);assert.equal(first.read(a).status,'empty');empty.denyWrite=true;
 const absent=first.capture(a,{title:'memory',attempt:'synthetic'});assert.equal(absent.status,'volatile');assert.equal(absent.safeWithoutPersistence,true);
 const existing=new MemoryStorage(),second=createDraftOwnerVault(()=>existing);second.setOwner(ownerA);const b=second.bind(taskA);assert.ok(b);assert.equal(second.capture(b,{title:'old'}).status,'ready');existing.denyWrite=true;
 const stale=second.capture(b,{title:'new',attempt:'synthetic'});assert.equal(stale.status,'volatile');assert.equal(stale.safeWithoutPersistence,false);
 const denied=new MemoryStorage(),third=createDraftOwnerVault(()=>denied);third.setOwner(ownerA);const c=third.bind(taskA);assert.ok(c);denied.denyRead=true;
 const unknown=third.capture(c,{title:'unknown',attempt:'synthetic'});assert.equal(unknown.status,'volatile');assert.equal(unknown.safeWithoutPersistence,false);
 const readback=new MemoryStorage(),fourth=createDraftOwnerVault(()=>readback);fourth.setOwner(ownerA);const d=fourth.bind(taskA);assert.ok(d);assert.equal(fourth.read(d).status,'empty');readback.denyReadback=true;
 const unconfirmed=fourth.capture(d,{title:'unconfirmed',attempt:'synthetic'});assert.equal(unconfirmed.status,'volatile');assert.equal(unconfirmed.safeWithoutPersistence,false);
});

test('failed readback is volatile until a later verified read confirms the exact write',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.read(lease).status,'empty');storage.denyReadback=true;assert.equal(vault.capture(lease,{title:'verify me'}).status,'volatile');assert.equal(vault.hasVolatile(),true);
 storage.denyReadback=false;const recovered=vault.read(lease);assert.equal(recovered.status,'ready');assert.deepEqual(recovered.value,{title:'verify me'});assert.equal(vault.hasVolatile(),false);
});

test('a later edit cannot overwrite an unseen stored copy while reads are denied',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.read(lease).status,'empty');storage.denyWrite=true;assert.equal(vault.capture(lease,{title:'first'}).status,'volatile');
 const external=envelope(taskA,{title:'external'});storage.values.set(key(taskA),external);storage.denyWrite=false;storage.denyRead=true;
 assert.equal(vault.capture(lease,{title:'latest'}).status,'volatile');assert.equal(storage.values.get(key(taskA)),external);assert.equal(vault.hasVolatile(),true);
 storage.denyRead=false;assert.equal(vault.read(lease).status,'conflict');assert.equal(storage.values.get(key(taskA)),external);
});

test('a new edit after failed readback remains volatile until the newer value is confirmed',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.read(lease).status,'empty');storage.denyReadback=true;assert.equal(vault.capture(lease,{title:'first'}).status,'volatile');
 assert.equal(vault.capture(lease,{title:'second'}).status,'volatile');storage.denyReadback=false;
 const observed=vault.read(lease);assert.equal(observed.status,'volatile');assert.deepEqual(observed.value,{title:'second'});assert.equal(vault.hasVolatile(),true);
 assert.equal(vault.capture(lease,{title:'second'}).status,'ready');assert.deepEqual(vault.read(lease).value,{title:'second'});
});

test('discard during an unreadable storage state keeps the memory copy and warns',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 assert.equal(vault.capture(lease,{title:'keep until storage known'}).status,'ready');const saved=storage.values.get(key(taskA));storage.denyRead=true;
 assert.equal(vault.discard(lease).status,'volatile');assert.equal(storage.values.get(key(taskA)),saved);assert.equal(vault.hasVolatile(),true);
 storage.denyRead=false;assert.deepEqual(vault.read(lease).value,{title:'keep until storage known'});
});

test('non-finite input remains in volatile memory instead of being silently serialized as null',async()=>{
 const {createDraftOwnerVault}=await api(),storage=new MemoryStorage(),vault=createDraftOwnerVault(()=>storage);vault.setOwner(ownerA);const lease=vault.bind(taskA);assert.ok(lease);
 const captured=vault.capture(lease,{estimate:NaN});assert.equal(captured.status,'volatile');assert.ok(Number.isNaN((captured.value as {estimate:number}).estimate));
 assert.equal(storage.values.size,0);assert.equal(vault.hasVolatile(),true);
});

test('a new page vault cannot recover another page memory-only snapshot',async()=>{
 const {createDraftOwnerVault,getDocumentDraftVault}=await api(),storage=new MemoryStorage();storage.denyWrite=true;
 const first=createDraftOwnerVault(()=>storage);first.setOwner(ownerA);const a=first.bind(taskA);assert.ok(a);assert.equal(first.capture(a,{title:'page one'}).status,'volatile');
 const second=createDraftOwnerVault(()=>storage);second.setOwner(ownerA);const b=second.bind(taskA);assert.ok(b);assert.equal(second.read(b).status,'empty');
 assert.equal(getDocumentDraftVault(),null);
});
