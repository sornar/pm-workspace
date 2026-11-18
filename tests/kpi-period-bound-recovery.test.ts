import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiError} from '../src/lib/client.ts';
import {createKpiPeriodRecovery,kpiPeriodRecoveryKey} from '../src/lib/kpi-period-recovery.ts';
import {parseKpiPeriodEnvelope} from '../src/domain/kpi-period-envelope.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';
import {recoverySidecarKey} from '../src/lib/recovery-journal.ts';
import type {KpiPeriodEnvelope,KpiPeriodBoundOutcome} from '../src/domain/kpi-period-view.ts';

const owner={actorId:'alice',workspaceId:'workspace'},key=kpiPeriodRecoveryKey(owner.workspaceId,owner.actorId);
const input:KpiPeriodEnvelope={requestId:'period-bound-001',cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE',version:2}};
const result={id:'cycle-a',version:3};
const lock=async<T>(_key:string,work:()=>Promise<T>)=>work();
function storage(){const values=new Map<string,string>();return {values,getItem:(key:string)=>values.get(key)??null,
 setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};}
async function receipt(envelope:KpiPeriodEnvelope,status:'completed'|'rejected'='completed'):Promise<KpiPeriodBoundOutcome>{
 const base={...owner,requestId:envelope.requestId,bindingVersion:1 as const,commandHash:await envelopeDigest('period',parseKpiPeriodEnvelope(envelope))};
 return status==='completed'?{status,...base,result}:{status,...base,error:{code:'CONFLICT',status:409}};
}

test('Period clears only after the server binds success to the owner and complete envelope',async()=>{
 const data=storage();let posts=0,checks=0;
 const writer=createKpiPeriodRecovery({storage:data,key,owner,lock,owns:()=>true,
  send:async envelope=>{posts++;assert.deepEqual(JSON.parse(data.getItem(key)!),envelope);return result;},
  outcome:async envelope=>{checks++;assert.deepEqual(envelope,input);return receipt(envelope);}});
 assert.deepEqual(await writer.write(input,'csrf'),result);assert.equal(writer.pending(),null);assert.equal(posts,1);assert.equal(checks,1);
});

test('Period retains unbound denial, unbound success and the same request after reconstruction',async()=>{
 for(const mode of ['denial','unbound-success','wrong-owner'] as const){
  const data=storage();const writer=createKpiPeriodRecovery({storage:data,key,owner,lock,owns:()=>true,
   send:async()=>{if(mode==='denial')throw new ApiError(403,'FORBIDDEN','Denied');return result;},
   outcome:async envelope=>mode==='unbound-success'?({status:'completed',result} as KpiPeriodBoundOutcome):
    {...await receipt(envelope),actorId:'bob'}});
  await assert.rejects(writer.write(input,'csrf'));assert.deepEqual(writer.pending(),input);
  await assert.rejects(writer.write({...input,requestId:'replacement-001'},'csrf'));
 }
});

test('Period clears a bound rejection only after checking current authorization',async()=>{
 const data=storage();let checks=0;const writer=createKpiPeriodRecovery({storage:data,key,owner,lock,owns:()=>true,
  send:async()=>{throw new ApiError(409,'CONFLICT','Changed','rejected');},outcome:async envelope=>{checks++;return receipt(envelope,'rejected');}});
 await assert.rejects(writer.write(input,'csrf'),{code:'CONFLICT'});assert.equal(writer.pending(),null);
 assert.equal(checks,1);assert.equal(JSON.parse(data.getItem(recoverySidecarKey(key))!).version,3);
});

test('Period quarantines marker-only history and rejects an owner/key mismatch',async()=>{
 const data=storage();data.setItem(recoverySidecarKey(key),JSON.stringify({version:2,state:'first-rejected',requestId:'lost-001'}));let posts=0;
 const writer=createKpiPeriodRecovery({storage:data,key,owner,lock,owns:()=>true,send:async()=>{posts++;return result;},outcome:async envelope=>receipt(envelope)});
 await assert.rejects(writer.write(input,'csrf'));assert.equal(posts,0);
 assert.throws(()=>createKpiPeriodRecovery({storage:storage(),key,owner:{...owner,actorId:'bob'},lock,owns:()=>true,
  send:async()=>result,outcome:async envelope=>receipt(envelope)}));
});
