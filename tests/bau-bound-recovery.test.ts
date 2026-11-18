import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiError} from '../src/lib/client.ts';
import {createBauRecovery,bauRecoveryKey} from '../src/lib/recurring-bau-recovery.ts';
import {parseBauEnvelope,type BauEnvelope,type BauBoundOutcome} from '../src/domain/bau-envelope.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';
import {recoverySidecarKey} from '../src/lib/recovery-journal.ts';

const owner={actorId:'alice',workspaceId:'workspace'},key=bauRecoveryKey(owner.workspaceId,owner.actorId);
const input:BauEnvelope={requestId:'bau-bound-001',command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:'schedule-a',version:2,status:'PAUSED'}};
const result={id:'schedule-a',version:3},lock=async<T>(_key:string,work:()=>Promise<T>)=>work();
function storage(){const values=new Map<string,string>();return {values,getItem:(key:string)=>values.get(key)??null,
 setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};}
async function receipt(envelope:BauEnvelope,status:'completed'|'rejected'='completed'):Promise<BauBoundOutcome>{
 const base={...owner,requestId:envelope.requestId,bindingVersion:1 as const,commandHash:await envelopeDigest('bau',parseBauEnvelope(envelope))};
 return status==='completed'?{status,...base,result}:{status,...base,error:{code:'CONFLICT',status:409}};
}

test('BAU clears only after an owner and full-envelope bound success',async()=>{
 const data=storage();let posts=0,checks=0;
 const writer=createBauRecovery({storage:data,key,owner,lock,owns:()=>true,
  send:async envelope=>{posts++;assert.deepEqual(JSON.parse(data.getItem(key)!),envelope);return result;},
  outcome:async envelope=>{checks++;return receipt(envelope);}});
 assert.deepEqual(await writer.write(input,'csrf'),result);assert.equal(writer.pending(),null);assert.equal(posts,1);assert.equal(checks,1);
});

test('BAU retains unbound denial, unbound success and wrong-owner outcomes',async()=>{
 for(const mode of ['denial','unbound-success','wrong-owner'] as const){
  const data=storage();const writer=createBauRecovery({storage:data,key,owner,lock,owns:()=>true,
   send:async()=>{if(mode==='denial')throw new ApiError(403,'FORBIDDEN','Denied');return result;},
   outcome:async envelope=>mode==='unbound-success'?({status:'completed',result} as BauBoundOutcome):{...await receipt(envelope),actorId:'bob'}});
  await assert.rejects(writer.write(input,'csrf'));assert.deepEqual(writer.pending(),input);
  await assert.rejects(writer.write({...input,requestId:'replacement-001'},'csrf'));
 }
});

test('BAU clears a bound rejection only after checking current authorization',async()=>{
 const data=storage();let checks=0;const writer=createBauRecovery({storage:data,key,owner,lock,owns:()=>true,
  send:async()=>{throw new ApiError(409,'CONFLICT','Changed','rejected');},outcome:async envelope=>{checks++;return receipt(envelope,'rejected');}});
 await assert.rejects(writer.write(input,'csrf'),{code:'CONFLICT'});assert.equal(writer.pending(),null);
 assert.equal(checks,1);assert.equal(JSON.parse(data.getItem(recoverySidecarKey(key))!).version,3);
});

test('BAU quarantines a marker without the original envelope and rejects owner/key mismatch',async()=>{
 const data=storage();data.setItem(recoverySidecarKey(key),JSON.stringify({version:2,state:'shape-acknowledged',requestId:'lost-001'}));let posts=0;
 const writer=createBauRecovery({storage:data,key,owner,lock,owns:()=>true,send:async()=>{posts++;return result;},outcome:receipt});
 await assert.rejects(writer.write(input,'csrf'));assert.equal(posts,0);
 assert.throws(()=>createBauRecovery({storage:storage(),key,owner:{...owner,actorId:'bob'},lock,owns:()=>true,send:async()=>result,outcome:receipt}));
});

test('BAU confirm cannot clear when its stored token differs from the receipt digest',async()=>{
 const data=storage(),original:BauEnvelope={requestId:'confirm-bound-001',command:{type:'CONFIRM_BAU_OCCURRENCES',scheduleId:'schedule-a',
  expectedVersion:2,previewToken:'token-one',selected:['2026-10-19']}};
 const occurrence={scheduleId:'schedule-a',originalRecurrenceId:'2026-10-19',taskId:'task-a',dueDate:'2026-10-23',
  createdBy:'alice',createdAt:'2026-10-19T03:00:00Z',calendarVersion:1};
 const writer=createBauRecovery({storage:data,key,owner,lock,owns:()=>true,send:async()=>[occurrence],outcome:async envelope=>{
  const changed=structuredClone(envelope);if(changed.command.type==='CONFIRM_BAU_OCCURRENCES')changed.command.previewToken='token-two';
  return {...await receipt(changed),result:[occurrence]};
 }});
 await assert.rejects(writer.write(original,'csrf'));assert.deepEqual(writer.pending(),original);
});
