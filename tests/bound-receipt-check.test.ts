import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyBoundReceipt} from '../src/lib/bound-receipt-check.ts';

const owner={actorId:'alice',workspaceId:'workspace-a'},envelope={requestId:'request-001',command:{type:'SAVE'}};
const hash='a'.repeat(64),digest=async()=>hash;
const verifyResult=(value:unknown)=>{
 if(!value||typeof value!=='object'||(value as {id?:unknown}).id!=='cycle-a')throw Error('bad result');
 return {id:'cycle-a'};
};
const verifyRejection=(code:unknown,status:unknown)=>code==='CONFLICT'&&status===409?{code:'CONFLICT',status:409}:null;
const success={status:'completed',actorId:'alice',workspaceId:'workspace-a',requestId:'request-001',bindingVersion:1,commandHash:hash,result:{id:'cycle-a'}};
const rejected={status:'rejected',actorId:'alice',workspaceId:'workspace-a',requestId:'request-001',bindingVersion:1,commandHash:hash,error:{code:'CONFLICT',status:409}};
const verify=(receipt:unknown,otherOwner=owner)=>verifyBoundReceipt({owner:otherOwner,envelope,service:'period',receipt,digest,verifyResult,verifyRejection});

test('bound verifier accepts matching complete and rejected outcomes',async()=>{
 const completed=await verify(success),failure=await verify(rejected);
 assert.equal(completed.kind,'completed');assert.equal(failure.kind,'rejected');
 assert.notEqual(completed.receipt,success);assert.notEqual(failure.receipt,rejected);
});

test('bound verifier rejects mismatched identity, full hash, state or result',async()=>{
 for(const candidate of [null,{}, {...success,actorId:'bob'}, {...success,workspaceId:'other'},
  {...success,requestId:'other'}, {...success,bindingVersion:2},{...success,commandHash:'b'.repeat(64)},
  {...success,commandHash:'A'.repeat(64)}, {...success,result:{id:'other'}}, {...success,extra:true},
  {...rejected,error:{code:'FORBIDDEN',status:403}}, {...rejected,error:{code:'CONFLICT',status:409,snapshot:'private'}},
  {status:'unfinished'}, {status:'legacy_unbound'}])await assert.rejects(verify(candidate));
 await assert.rejects(verify(success,{...owner,actorId:''}));
 await assert.rejects(verify({...success,actorId:'   '},{...owner,actorId:'   '}));
});

test('bound verifier does not accept a digest or rejection verifier failure',async()=>{
 await assert.rejects(verifyBoundReceipt({owner,envelope,service:'period',receipt:success,
  digest:async()=>{throw Error('crypto unavailable');},verifyResult,verifyRejection}));
 await assert.rejects(verifyBoundReceipt({owner,envelope,service:'period',receipt:rejected,digest,verifyResult,
  verifyRejection:()=>({code:'CONFLICT',status:400})}));
});
