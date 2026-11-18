import test from 'node:test';import assert from 'node:assert/strict';
import {readPending,persistPending,clearPending,readRecoveryMarker,recoveryKey} from '../src/lib/request-recovery.ts';
import {hasUnresolvedClassicKpiRecovery,recoverySidecarKey} from '../src/lib/recovery-journal.ts';
import {envelope} from './fixtures.ts';
const storage=()=>{const map=new Map<string,string>();return {getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};};

test('Classic KPI sign-out accepts a settled v3 marker only when the primary slot is empty',()=>{
 const store=storage(),key='classic-kpi-demo',sidecar=recoverySidecarKey(key);
 const settled=JSON.stringify({version:3,state:'settled',requestId:'request-001',commandHash:'a'.repeat(64)});
 assert.equal(hasUnresolvedClassicKpiRecovery(store,key),false);
 store.setItem(sidecar,settled);
 assert.equal(hasUnresolvedClassicKpiRecovery(store,key),false);
 assert.equal(store.getItem(sidecar),settled);
 store.setItem(key,'{"requestId":"request-002","command":{"type":"save"}}');
 assert.equal(hasUnresolvedClassicKpiRecovery(store,key),true);
 assert.notEqual(store.getItem(key),null);
 assert.equal(store.getItem(sidecar),settled);
});

test('Classic KPI sign-out warns on pending, legacy, invalid and unavailable storage',()=>{
 const store=storage(),key='classic-kpi-demo',sidecar=recoverySidecarKey(key);
 const valid={version:3,state:'settled',requestId:'request-001',commandHash:'a'.repeat(64)};
 const unresolved=[
  'invalid JSON',
  JSON.stringify({version:3,state:'pending',envelope:{requestId:'request-001',command:{type:'save'}}}),
  JSON.stringify({version:2,state:'shape-acknowledged',requestId:'request-001'}),
  JSON.stringify({...valid,commandHash:'a'.repeat(63)}),
  JSON.stringify({...valid,requestId:'short'}),
  JSON.stringify({...valid,extra:true}),
 ];
 for(const bytes of unresolved){
  store.setItem(sidecar,bytes);
  assert.equal(hasUnresolvedClassicKpiRecovery(store,key),true,bytes);
  assert.equal(store.getItem(sidecar),bytes);
 }
 assert.equal(hasUnresolvedClassicKpiRecovery({getItem(){throw Error('Unavailable');}},key),true);
});

test('request survives component recreation and is scoped to the same account',()=>{
 const store=storage(),key=recoveryKey('workspace','alice'),request=envelope({type:'CREATE_TASK',fields:{title:'Recover',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'reload-request');
 persistPending(store,key,request);assert.deepEqual(readPending(store,key),request);assert.equal(readPending(store,recoveryKey('workspace','bob')),null);
 assert.throws(()=>clearPending(store,key,'different-id'),/pending|reconcil/i);assert.deepEqual(readPending(store,key),request);clearPending(store,key,request.requestId);assert.equal(readPending(store,key),null);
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

test('a post-removal read failure retains the original request after reconstruction',()=>{
 const backing=storage(),key=recoveryKey('workspace','alice');let blocked=false;
 const faulty={...backing,getItem:(name:string)=>{if(blocked)throw Error('Synthetic read failure');return backing.getItem(name);},
  removeItem:(name:string)=>{backing.removeItem(name);if(name===key)blocked=true;}};
 const original=envelope({type:'CREATE_TASK',fields:{title:'Recovery survives reload',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'post-remove-request');
 persistPending(faulty,key,original);
 assert.throws(()=>clearPending(faulty,key,original.requestId),/Synthetic read failure/);
 blocked=false;
 assert.deepEqual(readPending(faulty,key),original);
 assert.throws(()=>persistPending(faulty,key,{...original,requestId:'replacement-request'}),/pending|previous|resolve/i);
});

test('a sidecar write that throws after taking effect blocks replacement after reconstruction',()=>{
 const backing=storage(),key=recoveryKey('workspace','alice');let first=true;
 const faulty={...backing,setItem:(name:string,value:string)=>{backing.setItem(name,value);if(first){first=false;throw Error('Synthetic write failure');}}};
 const original=envelope({type:'CREATE_TASK',fields:{title:'Pending before dispatch',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'write-failure-request');
 assert.throws(()=>persistPending(faulty,key,original),/Synthetic write failure/);
 assert.deepEqual(readPending(backing,key),original);
 assert.throws(()=>persistPending(backing,key,{...original,requestId:'replacement-request'}),/pending|previous|resolve/i);
});

test('a legacy primary is copied before removal and its exact command remains recoverable',()=>{
 const backing=storage(),key=recoveryKey('workspace','alice');let blocked=false;
 const original=envelope({type:'CREATE_TASK',fields:{title:'  Preserve spaces  ',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'legacy-request-001');
 backing.setItem(key,JSON.stringify(original));
 const faulty={...backing,getItem:(name:string)=>{if(blocked)throw Error('Synthetic read failure');return backing.getItem(name);},
  removeItem:(name:string)=>{backing.removeItem(name);if(name===key)blocked=true;}};
 assert.throws(()=>clearPending(faulty,key,original.requestId),/Synthetic read failure/);
 blocked=false;assert.deepEqual(readPending(backing,key),original);
});

test('corrupt or conflicting sidecars block reads and replacement without erasing either request',()=>{
 const backing=storage(),key=recoveryKey('workspace','alice'),side='pm-journal-sidecar:v2:'+encodeURIComponent(key);
 const original=envelope({type:'CREATE_TASK',fields:{title:'Original',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'original-request');
 const other={...original,requestId:'different-request'};
 for(const value of ['{broken',JSON.stringify({version:2,state:'pending',envelope:other})]){
  backing.setItem(key,JSON.stringify(original));backing.setItem(side,value);
  assert.throws(()=>readPending(backing,key));assert.throws(()=>persistPending(backing,key,other));
  assert.equal(backing.getItem(key),JSON.stringify(original));assert.equal(backing.getItem(side),value);
 }
});

test('a resolved marker contains no command and is replaced by the next pending request',()=>{
 const backing=storage(),key=recoveryKey('workspace','alice'),side='pm-journal-sidecar:v2:'+encodeURIComponent(key);
 const original=envelope({type:'CREATE_TASK',fields:{title:'Private synthetic text',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'resolved-request');
 persistPending(backing,key,original);clearPending(backing,key,original.requestId);
 assert.deepEqual(JSON.parse(backing.getItem(side)!),{version:2,state:'shape-acknowledged',requestId:'resolved-request'});
 assert.equal(readPending(backing,key),null);
 const next={...original,requestId:'next-request'};persistPending(backing,key,next);assert.deepEqual(readPending(backing,key),next);
});

test('each clear transition retains the pending envelope or a matching marker after storage faults',()=>{
 const key=recoveryKey('workspace','alice');
 const original=envelope({type:'CREATE_TASK',fields:{title:'Fault boundary',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'boundary-request');
 for(let failAt=1;failAt<=6;failAt++)for(const mode of ['before','after'] as const){
  const values=new Map<string,string>();let count=0,active=false;
  const step=<T>(work:()=>T):T=>{count++;if(active&&count===failAt&&mode==='before')throw Error('Injected storage failure');const result=work();if(active&&count===failAt&&mode==='after')throw Error('Injected storage failure');return result;};
  const data={getItem:(name:string)=>step(()=>values.get(name)??null),setItem:(name:string,value:string)=>step(()=>{values.set(name,value);}),removeItem:(name:string)=>step(()=>{values.delete(name);})};
  persistPending(data,key,original);count=0;active=true;
  assert.throws(()=>clearPending(data,key,original.requestId),/Injected storage failure/,`${failAt} ${mode}`);
  active=false;const pending=readPending(data,key),marker=readRecoveryMarker(data,key);
  if(pending){assert.deepEqual(pending,original);assert.equal(marker,null);assert.throws(()=>persistPending(data,key,{...original,requestId:'different-request'}));}
  else assert.deepEqual(marker,{state:'shape-acknowledged',requestId:original.requestId});
 }
});

test('each new-request transition preserves the prior marker or the new envelope after storage faults',()=>{
 const key=recoveryKey('workspace','alice');
 const previous=envelope({type:'CREATE_TASK',fields:{title:'Prior result',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'previous-request');
 const next={...previous,requestId:'next-boundary-request'};
 for(let failAt=1;failAt<=6;failAt++)for(const mode of ['before','after'] as const){
  const values=new Map<string,string>();let count=0,active=false;
  const step=<T>(work:()=>T):T=>{count++;if(active&&count===failAt&&mode==='before')throw Error('Injected storage failure');const result=work();if(active&&count===failAt&&mode==='after')throw Error('Injected storage failure');return result;};
  const data={getItem:(name:string)=>step(()=>values.get(name)??null),setItem:(name:string,value:string)=>step(()=>{values.set(name,value);}),removeItem:(name:string)=>step(()=>{values.delete(name);})};
  persistPending(data,key,previous);clearPending(data,key,previous.requestId);count=0;active=true;
  assert.throws(()=>persistPending(data,key,next),/Injected storage failure/,`${failAt} ${mode}`);
  active=false;const pending=readPending(data,key),marker=readRecoveryMarker(data,key);
  if(pending){assert.deepEqual(pending,next);assert.equal(marker,null);}
  else assert.deepEqual(marker,{state:'shape-acknowledged',requestId:previous.requestId});
 }
});
