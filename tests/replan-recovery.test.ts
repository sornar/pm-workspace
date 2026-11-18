import test from 'node:test';
import assert from 'node:assert/strict';
import {persistPending,readPending,recoveryKey} from '../src/lib/request-recovery.ts';
import {recoverySidecarKey} from '../src/lib/recovery-journal.ts';

const envelope={requestId:'legacy-replan',command:{type:'CREATE_PROJECT_PLAN',projectId:'synthetic-project',title:'Old title',startDate:'2026-09-14',ownerId:'alice'}} as const;
const owner={workspaceId:'synthetic-workspace',actorId:'pm'};
const hash='dcb1d8b90c6b4ad3c6bb4d1d686247712dbe73bb2ed6a8468f9eade2a96396c6';
const completed={status:'completed',...owner,requestId:envelope.requestId,commandHash:hash,result:{id:'synthetic-plan',version:1}};

async function moduleUnderTest(){
 const path='../src/lib/replan-recovery.ts';
 const module=await import(path).catch((error:NodeJS.ErrnoException)=>{
  if(error.code==='ERR_MODULE_NOT_FOUND'&&error.message.includes('replan-recovery.ts'))return null;
  throw error;
 });
 assert.ok(module,'Replan receipt verifier must exist');
 return module;
}

test('the browser digest matches the established legacy normalized command hash',async()=>{
 const api=await moduleUnderTest();
 assert.equal(await api.replanCommandDigest(envelope),hash);
});

test('only a completed receipt bound to the owner and exact command returns its result',async()=>{
 const api=await moduleUnderTest();
 assert.deepEqual(await api.verifyReplanReceipt(owner,envelope,completed),{id:'synthetic-plan',version:1});
 assert.equal(await api.verifyReplanReceipt(owner,envelope,{status:'pending'}),null);
 for(const altered of [
  {...completed,actorId:'other'}, {...completed,workspaceId:'other'}, {...completed,requestId:'other'},
  {...completed,commandHash:'0'.repeat(64)}, {...completed,result:{id:'',version:1}},
  {...completed,result:{id:'synthetic-plan',version:0}}, {...completed,extra:true}
 ])await assert.rejects(()=>api.verifyReplanReceipt(owner,envelope,altered));
});

test('receipt accessors are rejected without executing supplied getters',async()=>{
 const api=await moduleUnderTest();let reads=0;
 const receipt=Object.defineProperty({},'status',{enumerable:true,get(){reads++;return 'pending';}});
 await assert.rejects(()=>api.verifyReplanReceipt(owner,envelope,receipt));
 assert.equal(reads,0);
});

test('a completely evicted journal is indistinguishable from a never-used journal',()=>{
 const makeStorage=()=>{const values=new Map<string,string>();return {getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};};
 const key=recoveryKey(owner.workspaceId,owner.actorId),evicted=makeStorage(),neverUsed=makeStorage();
 persistPending(evicted,key,envelope);
 assert.deepEqual(readPending(evicted,key),envelope);
 evicted.removeItem(key);evicted.removeItem(recoverySidecarKey(key));
 assert.equal(readPending(evicted,key),readPending(neverUsed,key));
 assert.equal(readPending(evicted,key),null);
});
