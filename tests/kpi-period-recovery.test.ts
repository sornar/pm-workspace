import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiError} from '../src/lib/client.ts';
import type {RecoveryStorage} from '../src/lib/request-recovery.ts';
import {createKpiPeriodRecovery,kpiPeriodRecoveryKey} from '../src/lib/kpi-period-recovery.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';
import {parseKpiPeriodEnvelope} from '../src/domain/kpi-period-envelope.ts';
import type {KpiPeriodEnvelope,KpiPeriodBoundOutcome} from '../src/domain/kpi-period-view.ts';

const owner={workspaceId:'workspace',actorId:'alice'},key=kpiPeriodRecoveryKey(owner.workspaceId,owner.actorId);
const envelope=(requestId='request-period-001'):KpiPeriodEnvelope=>({requestId,cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE',version:2}});
const result={id:'cycle-a',version:3};
function storage(){const values=new Map<string,string>();return {values,getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};}
function mutex(){let pending=Promise.resolve();return async<T>(_key:string,work:()=>Promise<T>):Promise<T>=>{
 const previous=pending;let done!:()=>void;pending=new Promise<void>(resolve=>{done=resolve;});await previous;
 try{return await work();}finally{done();}
};}
async function completed(input:KpiPeriodEnvelope,value:unknown=result):Promise<KpiPeriodBoundOutcome>{
 return {status:'completed',...owner,requestId:input.requestId,bindingVersion:1,
  commandHash:await envelopeDigest('period',parseKpiPeriodEnvelope(input)),result:value as typeof result};
}
const unfinished=(input:KpiPeriodEnvelope):KpiPeriodBoundOutcome=>({status:'unfinished',...owner,requestId:input.requestId});

test('KP1 persists the exact envelope before dispatch and confirms its bound outcome',async()=>{
 const data=storage();let sent=0,checks=0;
 const writer=createKpiPeriodRecovery({storage:data,key,owner,lock:mutex(),owns:()=>true,
  send:async input=>{sent++;assert.deepEqual(JSON.parse(data.getItem(key)!),input);return result;},
  outcome:async input=>{checks++;return completed(input);}});
 assert.deepEqual(await writer.write(envelope(),'csrf'),result);assert.equal(sent,1);assert.equal(checks,1);assert.equal(writer.pending(),null);
});

test('KP1 never dispatches when storage cannot persist, is corrupt, or Web Locks are missing',async()=>{
 for(const mode of ['throw','mismatch','corrupt','locks'] as const){
  const data=storage();let sends=0;
  if(mode==='corrupt')data.values.set(key,'{not-json');
  if(mode==='throw')data.setItem=()=>{throw Error('STORAGE_DENIED');};
  if(mode==='mismatch')data.setItem=()=>{};
  const writer=createKpiPeriodRecovery({storage:data,key,owner,lock:mode==='locks'?undefined:mutex(),owns:()=>true,
   send:async()=>{sends++;return result;},outcome:async input=>unfinished(input)});
  await assert.rejects(writer.write(envelope(),'csrf'));assert.equal(sends,0,mode);
  if(mode==='corrupt')assert.equal(data.values.get(key),'{not-json');
 }
});

test('KP1 checks a lost commit after reconstruction without replaying its POST',async()=>{
 const data=storage();let sends=0,outcomes=0;
 const ports={storage:data,key,owner,lock:mutex(),owns:()=>true,send:async()=>{sends++;throw new ApiError(0,'NETWORK','Response lost','unknown');},
  outcome:async(input:KpiPeriodEnvelope)=>{outcomes++;return completed(input);}};
 await assert.rejects(createKpiPeriodRecovery(ports).write(envelope(),'csrf'));
 const restored=createKpiPeriodRecovery(ports);assert.equal(restored.pending()?.requestId,envelope().requestId);
 assert.deepEqual(await restored.check(),{status:'completed',result});assert.equal(sends,1);assert.equal(outcomes,1);assert.equal(restored.pending(),null);
});

test('KP1 keeps unfinished writes and refuses replacement payloads or request IDs',async()=>{
 const data=storage();let sends=0;
 const writer=createKpiPeriodRecovery({storage:data,key,owner,lock:mutex(),owns:()=>true,
  send:async()=>{sends++;throw new ApiError(503,'UNAVAILABLE','Unknown write','unknown');},outcome:async input=>unfinished(input)});
 await assert.rejects(writer.write(envelope(),'csrf'));assert.deepEqual(await writer.check(),{status:'unfinished'});assert.ok(writer.pending());
 await assert.rejects(writer.write(envelope('replacement-id-001'),'csrf'));
 await assert.rejects(writer.write({...envelope(),command:{type:'CLOSE_KPI_CYCLE',version:2}},'csrf'));assert.equal(sends,1);
});

test('KP1 explicit retry checks first, sends only the same envelope, then verifies the outcome',async()=>{
 const data=storage(),sent:KpiPeriodEnvelope[]=[],events:string[]=[];let fail=true;
 const writer=createKpiPeriodRecovery({storage:data,key,owner,lock:mutex(),owns:()=>true,
  send:async input=>{events.push('POST');sent.push(structuredClone(input));if(fail)throw new ApiError(0,'NETWORK','Lost','unknown');return result;},
  outcome:async input=>{events.push('CHECK');return fail?unfinished(input):events.filter(x=>x==='POST').length===1?unfinished(input):completed(input);}});
 await assert.rejects(writer.write(envelope(),'csrf'));fail=false;
 assert.deepEqual(await writer.retry('csrf'),result);assert.deepEqual(sent,[envelope(),envelope()]);
 assert.deepEqual(events,['POST','CHECK','POST','CHECK']);
});

test('KP1 retry returns an already completed bound receipt without another POST',async()=>{
 const data=storage();let sends=0;
 const writer=createKpiPeriodRecovery({storage:data,key,owner,lock:mutex(),owns:()=>true,
  send:async()=>{sends++;throw new ApiError(0,'NETWORK','Lost','unknown');},outcome:completed});
 await assert.rejects(writer.write(envelope(),'csrf'));assert.deepEqual(await writer.retry('csrf'),result);assert.equal(sends,1);
});

test('KP1 first unbound 403 and subsequent denial keep the original journal',async()=>{
 const data=storage();
 const writer=createKpiPeriodRecovery({storage:data,key,owner,lock:mutex(),owns:()=>true,
  send:async()=>{throw new ApiError(403,'FORBIDDEN','Current actor denied');},
  outcome:async()=>{throw new ApiError(403,'FORBIDDEN','Membership revoked');}});
 await assert.rejects(writer.write(envelope(),'csrf'));assert.deepEqual(writer.pending(),envelope());
 await assert.rejects(writer.check());await assert.rejects(writer.retry('csrf'));assert.equal(writer.pending()?.requestId,envelope().requestId);
});

test('KP1 journal keys isolate actors and workspaces; a changed owner cannot dispatch',async()=>{
 const data=storage();let owns=true,sends=0;
 const writer=createKpiPeriodRecovery({storage:data,key,owner,owns:()=>owns,
  lock:async<T>(_key:string,work:()=>Promise<T>)=>{owns=false;return work();},
  send:async()=>{sends++;return result;},outcome:completed});
 await assert.rejects(writer.write(envelope(),'csrf'),/changed|scope|session/i);assert.equal(sends,0);
 assert.notEqual(key,kpiPeriodRecoveryKey('workspace','bob'));assert.notEqual(key,kpiPeriodRecoveryKey('other','alice'));
 assert.equal(data.getItem(key),null);
});

test('KP1 same-channel writes serialize and recheck the prior settlement',async()=>{
 const data=storage(),lock=mutex();let active=0,maxActive=0,release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 const ports={storage:data,key,owner,lock,owns:()=>true,send:async()=>{active++;maxActive=Math.max(maxActive,active);await wait;active--;return result;},outcome:completed};
 const first=createKpiPeriodRecovery(ports).write(envelope('parallel-first-001'),'csrf');
 const second=createKpiPeriodRecovery(ports).write(envelope('parallel-second-001'),'csrf');
 release();await Promise.all([first,second]);assert.equal(maxActive,1);assert.equal(data.getItem(key),null);
});

test('KP1 malformed or mismatched bound outcomes cannot erase an unresolved journal',async()=>{
 for(const invalid of [{},{id:'other-cycle',version:3},{id:'cycle-a',version:0},{id:'cycle-a',version:4}]){
  const data=storage();const writer=createKpiPeriodRecovery({storage:data,key,owner,lock:mutex(),owns:()=>true,
   send:async()=>result,outcome:async input=>completed(input,invalid)});
  await assert.rejects(writer.write(envelope(),'csrf'));assert.ok(writer.pending());
  await assert.rejects(writer.check());assert.ok(writer.pending());
 }
});

test('KP1 a response after an actor change stays journaled for the original owner',async()=>{
 const data=storage();let owns=true;
 const writer=createKpiPeriodRecovery({storage:data,key,owner,lock:mutex(),owns:()=>owns,
  send:async()=>{owns=false;return result;},outcome:completed});
 await assert.rejects(writer.write(envelope(),'csrf'),/changed|scope|session/i);
 assert.equal(JSON.parse(data.getItem(key)!).requestId,envelope().requestId);
 const returned=createKpiPeriodRecovery({storage:data,key,owner,lock:mutex(),owns:()=>true,send:async()=>{throw Error('Must not retry');},outcome:completed});
 assert.deepEqual(await returned.check(),{status:'completed',result});assert.equal(data.getItem(key),null);
});

test('KP1 failed journal removal stays recoverable and never permits a silent new write',async()=>{
 const data=storage();let sends=0;const storageThatCannotRemove:RecoveryStorage={...data,removeItem:()=>{}};
 const writer=createKpiPeriodRecovery({storage:storageThatCannotRemove,key,owner,lock:mutex(),owns:()=>true,
  send:async()=>{sends++;return result;},outcome:completed});
 await assert.rejects(writer.write(envelope(),'csrf'));assert.equal(sends,1);assert.ok(writer.pending());
 await assert.rejects(writer.write(envelope('replacement-after-remove'),'csrf'));assert.equal(sends,1);
});
