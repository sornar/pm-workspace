import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiError} from '../src/lib/client.ts';
import type {RecoveryStorage} from '../src/lib/request-recovery.ts';
import {createKpiPeriodRecovery,kpiPeriodRecoveryKey} from '../src/lib/kpi-period-recovery.ts';
import type {KpiPeriodEnvelope,KpiPeriodOutcome} from '../src/domain/kpi-period-view.ts';

const envelope=(requestId='request-period-001'):KpiPeriodEnvelope=>({requestId,cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE',version:2}});
function storage(){const values=new Map<string,string>();return {values,getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};}
function mutex(){let pending=Promise.resolve();return async<T>(_key:string,work:()=>Promise<T>):Promise<T>=>{
 const previous=pending;let done!:()=>void;pending=new Promise<void>(resolve=>{done=resolve;});await previous;
 try{return await work();}finally{done();}
};}
const result={id:'cycle-a',version:3};

test('KP1 recovery persists and verifies the exact envelope before any dispatch',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let sent=0;
 const writer=createKpiPeriodRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  send:async input=>{sent++;assert.deepEqual(JSON.parse(data.getItem(key)!),input);return result;},outcome:async()=>({status:'unfinished'})});
 assert.deepEqual(await writer.write(envelope(),'csrf'),result);assert.equal(sent,1);assert.equal(writer.pending(),null);
});
test('KP1 recovery never dispatches when storage cannot persist, is corrupt, or Web Locks are missing',async()=>{
 for(const mode of ['throw','mismatch','corrupt','locks'] as const){
  const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let sends=0;
  if(mode==='corrupt')data.values.set(key,'{not-json');
  if(mode==='throw')data.setItem=()=>{throw Error('STORAGE_DENIED');};
  if(mode==='mismatch')data.setItem=()=>{};
  const writer=createKpiPeriodRecovery({storage:data,key,lock:mode==='locks'?undefined:mutex(),owns:()=>true,
   send:async()=>{sends++;return result;},outcome:async()=>({status:'unfinished'})});
  await assert.rejects(writer.write(envelope(),'csrf'));assert.equal(sends,0,mode);
  if(mode==='corrupt')assert.equal(data.values.get(key),'{not-json','Corruption must not erase an unknown request');
 }
});
test('KP1 recovery checks a lost commit after reconstruction without replaying its POST',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let sends=0,outcomes=0;
 const ports={storage:data,key,lock:mutex(),owns:()=>true,send:async()=>{sends++;throw new ApiError(0,'NETWORK','Response lost','unknown');},
  outcome:async(id:string):Promise<KpiPeriodOutcome>=>{outcomes++;assert.equal(id,envelope().requestId);return {status:'completed',result};}};
 await assert.rejects(createKpiPeriodRecovery(ports).write(envelope(),'csrf'));
 const restored=createKpiPeriodRecovery(ports);assert.equal(restored.pending()?.requestId,envelope().requestId);
 assert.deepEqual(await restored.check(),{status:'completed',result});assert.equal(sends,1);assert.equal(outcomes,1);assert.equal(restored.pending(),null);
});
test('KP1 recovery keeps unfinished writes and refuses replacement payloads or request IDs',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let sends=0;
 const writer=createKpiPeriodRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  send:async()=>{sends++;throw new ApiError(503,'UNAVAILABLE','Unknown write','unknown');},outcome:async()=>({status:'unfinished'})});
 await assert.rejects(writer.write(envelope(),'csrf'));
 assert.deepEqual(await writer.check(),{status:'unfinished'});assert.ok(writer.pending());
 await assert.rejects(writer.write(envelope('replacement-id-001'),'csrf'),/previous|pending|Resolve/i);
 await assert.rejects(writer.write({...envelope(),command:{type:'CLOSE_KPI_CYCLE',version:2}},'csrf'),/previous|pending|Resolve/i);
 assert.equal(sends,1);
});
test('KP1 explicit retry always checks the outcome and sends only the same envelope if unfinished',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice'),sent:KpiPeriodEnvelope[]=[],events:string[]=[];let fail=true;
 const writer=createKpiPeriodRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  send:async input=>{events.push('POST');sent.push(structuredClone(input));if(fail)throw new ApiError(0,'NETWORK','Lost','unknown');return result;},
  outcome:async()=>{events.push('GET');return {status:'unfinished'};}});
 await assert.rejects(writer.write(envelope(),'csrf'));fail=false;
 assert.deepEqual(await writer.retry('csrf'),result);assert.deepEqual(sent,[envelope(),envelope()]);assert.deepEqual(events,['POST','GET','POST']);
});
test('KP1 retry returns an already completed receipt without another POST',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let sends=0;
 const writer=createKpiPeriodRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  send:async()=>{sends++;throw new ApiError(0,'NETWORK','Lost','unknown');},outcome:async()=>({status:'completed',result})});
 await assert.rejects(writer.write(envelope(),'csrf'));assert.deepEqual(await writer.retry('csrf'),result);assert.equal(sends,1);
});
test('KP1 a definite first rejection clears the journal, but 403 after uncertainty must retain it',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let unknown=false;
 const writer=createKpiPeriodRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  send:async()=>{if(unknown)throw new ApiError(0,'NETWORK','Lost','unknown');throw new ApiError(403,'FORBIDDEN','Current actor denied');},
  outcome:async()=>{throw new ApiError(403,'FORBIDDEN','Membership revoked');}});
 await assert.rejects(writer.write(envelope(),'csrf'));assert.equal(writer.pending(),null);
 unknown=true;await assert.rejects(writer.write(envelope(),'csrf'));unknown=false;
 await assert.rejects(writer.check());await assert.rejects(writer.retry('csrf'));assert.equal(writer.pending()?.requestId,envelope().requestId);
});
test('KP1 journal keys isolate actor/workspace and a changed owner cannot dispatch a queued write',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let owns=true,sends=0;
 const writer=createKpiPeriodRecovery({storage:data,key,owns:()=>owns,
  lock:async<T>(_key:string,work:()=>Promise<T>)=>{owns=false;return work();},
  send:async()=>{sends++;return result;},outcome:async()=>({status:'unfinished'})});
 await assert.rejects(writer.write(envelope(),'csrf'),/changed|scope|session/i);assert.equal(sends,0);
 assert.notEqual(key,kpiPeriodRecoveryKey('workspace','bob'));assert.notEqual(key,kpiPeriodRecoveryKey('other','alice'));
 assert.equal(data.getItem(key),null);
});
test('KP1 same-channel writes are serialized across independent recovery instances',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice'),lock=mutex();let active=0,maxActive=0,release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 const ports={storage:data,key,lock,owns:()=>true,send:async()=>{active++;maxActive=Math.max(maxActive,active);await wait;active--;return result;},outcome:async():Promise<KpiPeriodOutcome>=>({status:'unfinished'})};
 const first=createKpiPeriodRecovery(ports).write(envelope('parallel-first-001'),'csrf');
 const second=createKpiPeriodRecovery(ports).write(envelope('parallel-second-001'),'csrf');
 release();await Promise.all([first,second]);assert.equal(maxActive,1);assert.equal(data.getItem(key),null);
});
test('KP1 malformed or mismatched success payloads cannot erase an unresolved journal',async()=>{
 for(const invalid of [{},{id:'other-cycle',version:3},{id:'cycle-a',version:0}]){
  const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');
  const writer=createKpiPeriodRecovery({storage:data,key,lock:mutex(),owns:()=>true,
   send:async()=>invalid as {id:string;version:number},outcome:async()=>({status:'completed',result:invalid as {id:string;version:number}})});
  await assert.rejects(writer.write(envelope(),'csrf'));assert.ok(writer.pending());
  await assert.rejects(writer.check());assert.ok(writer.pending());
 }
});
test('KP1 a response arriving after the actor changes stays journaled for its original owner',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let owns=true;
 const writer=createKpiPeriodRecovery({storage:data,key,lock:mutex(),owns:()=>owns,
  send:async()=>{owns=false;return result;},outcome:async()=>({status:'completed',result})});
 await assert.rejects(writer.write(envelope(),'csrf'),/changed|scope|session/i);
 assert.equal(JSON.parse(data.getItem(key)!).requestId,envelope().requestId);
 const returned=createKpiPeriodRecovery({storage:data,key,lock:mutex(),owns:()=>true,send:async()=>{throw Error('Must not retry');},outcome:async()=>({status:'completed',result})});
 assert.deepEqual(await returned.check(),{status:'completed',result});assert.equal(data.getItem(key),null);
});
test('KP1 failed journal removal after a commit stays recoverable and never permits a silent new write',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let sends=0;
 const storageThatCannotRemove:RecoveryStorage={...data,removeItem:()=>{}};
 const writer=createKpiPeriodRecovery({storage:storageThatCannotRemove,key,lock:mutex(),owns:()=>true,
  send:async()=>{sends++;return result;},outcome:async()=>({status:'completed',result})});
 await assert.rejects(writer.write(envelope(),'csrf'));assert.equal(sends,1);assert.ok(writer.pending());
 await assert.rejects(writer.write(envelope('replacement-after-remove'),'csrf'));assert.equal(sends,1);
});
