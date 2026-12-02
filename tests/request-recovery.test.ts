import test from 'node:test';import assert from 'node:assert/strict';
import {readPending,persistPending,clearPending,recoveryKey,keepWorkspacePending} from '../src/lib/request-recovery.ts';
import {ApiError} from '../src/lib/client.ts';
import {envelope} from './fixtures.ts';
const storage=()=>{const map=new Map<string,string>();return {getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};};
test('request survives component recreation and is scoped to the same account',()=>{
 const store=storage(),key=recoveryKey('workspace','alice'),request=envelope({type:'CREATE_TASK',fields:{title:'Recover',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'reload-request');
 persistPending(store,key,request);assert.deepEqual(readPending(store,key),request);assert.equal(readPending(store,recoveryKey('workspace','bob')),null);
 clearPending(store,key,'different-id');assert.deepEqual(readPending(store,key),request);clearPending(store,key,request.requestId);assert.equal(readPending(store,key),null);
});
test('a second unresolved request and corrupt storage fail closed',()=>{
 const store=storage(),request=envelope({type:'CREATE_TASK',fields:{title:'Recover',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'reload-request');
 persistPending(store,'key',request);assert.throws(()=>persistPending(store,'key',{...request,requestId:'another-request'}));
 store.setItem('key','not-json');assert.throws(()=>readPending(store,'key'));
});

test('legacy recovery detects a silently failed journal removal after a completed request',()=>{
 const store=storage(),request=envelope({type:'CREATE_TASK',fields:{title:'Recover',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'remove-failure-request');
 persistPending(store,'key',request);
 const cannotRemove={...store,removeItem:()=>{}};
 assert.throws(()=>clearPending(cannotRemove,'key',request.requestId),/clear|pending|recover/i);
 assert.deepEqual(readPending(store,'key'),request);
 assert.throws(()=>persistPending(store,'key',{...request,requestId:'different-request'}));
});

test('Recovery clears only the journal for an exact terminal rejection',()=>{
 const store=storage(),key=recoveryKey('workspace','alice'),other=recoveryKey('workspace','bob');
 const request=envelope({type:'UPDATE_TASK',id:'task1',version:100,patch:{title:'Retain draft'}},'exact-rejected-request');
 persistPending(store,key,request);persistPending(store,other,request);
 for(const error of [new ApiError(409,'WRITE_CUTOVER_REJECTED','Missing marker'),
  new ApiError(403,'FORBIDDEN','Revoked'),new ApiError(409,'IDEMPOTENCY_CONFLICT','Different', 'not_committed'),
  new ApiError(503,'WRITE_CUTOVER_REJECTED','Uncertain', 'unknown')])assert.equal(keepWorkspacePending(error,true),true);
 const known=new ApiError(409,'WRITE_CUTOVER_REJECTED','Original request was rejected','not_committed');
 if(!keepWorkspacePending(known,true))clearPending(store,key,request.requestId);
 assert.equal(readPending(store,key),null);assert.deepEqual(readPending(store,other),request);
 assert.equal(keepWorkspacePending(new ApiError(409,'CONFLICT','Fresh definite rejection'),false),false);
});
