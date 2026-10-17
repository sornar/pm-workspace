import test from 'node:test';import assert from 'node:assert/strict';
import {readPending,persistPending,clearPending,recoveryKey} from '../src/lib/request-recovery.ts';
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
