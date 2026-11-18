import test from 'node:test';
import assert from 'node:assert/strict';
import {createBoundRecovery} from '../src/lib/bound-recovery-controller.ts';
import {createBoundJournal} from '../src/lib/bound-recovery-journal.ts';
import {verifyBoundReceipt} from '../src/lib/bound-receipt-check.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';
import {recoverySidecarKey} from '../src/lib/recovery-journal.ts';

type Envelope={requestId:string;command:{type:string}};
const owner={actorId:'alice',workspaceId:'workspace'},key='period:workspace:alice';
const input:Envelope={requestId:'request-001',command:{type:'SAVE'}};
const result={id:'cycle-a',version:2};
function storage(){const values=new Map<string,string>();return {values,getItem:(key:string)=>values.get(key)??null,
 setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};}
function parse(value:unknown):Envelope{if(!value||typeof value!=='object'||typeof (value as Envelope).requestId!=='string'||!(value as Envelope).command)throw Error('bad envelope');return structuredClone(value as Envelope);}
const lock=async<T>(_key:string,work:()=>Promise<T>)=>work();
async function bound(envelope:Envelope,status:'completed'|'rejected'='completed'){
 return {status,...owner,requestId:envelope.requestId,bindingVersion:1,commandHash:await envelopeDigest('period',envelope),
  ...(status==='completed'?{result}:{error:{code:'CONFLICT',status:409}})};
}
function harness(){
 const data=storage();let owns=true,send: (value:Envelope)=>Promise<unknown>=async()=>result;
 let outcome:(value:Envelope)=>Promise<unknown>=value=>bound(value);const events:string[]=[];
 const create=()=>createBoundRecovery<Envelope,typeof result>({key,owns:()=>owns,lock,parse,
  journal:createBoundJournal(data,key,parse),
  send:async value=>{events.push('POST');return send(value);},outcome:async value=>{events.push('OUTCOME');return outcome(value);},
  digest:value=>envelopeDigest('period',value),
  verify:(receipt,envelope)=>verifyBoundReceipt({owner,envelope,service:'period',receipt,
   digest:(_service,value)=>envelopeDigest('period',value),verifyResult:value=>{
    if(JSON.stringify(value)!==JSON.stringify(result))throw Error('invalid result');return result;},
   verifyRejection:(code,status)=>code==='CONFLICT'&&status===409?{code:'CONFLICT',status:409}:null}),
  isUnfinished:(value,envelope)=>JSON.stringify(value)===JSON.stringify({status:'unfinished',requestId:envelope.requestId,...owner}),
  rejectedError:error=>Object.assign(Error(error.code),{code:error.code,status:error.status}),unknownError:()=>Error('unknown outcome')});
 return {data,events,create,setOwns:(value:boolean)=>{owns=value;},setSend:(fn:typeof send)=>{send=fn;},setOutcome:(fn:typeof outcome)=>{outcome=fn;}};
}

test('only a matching bound receipt settles a successful POST',async()=>{
 const h=harness(),recovery=h.create();assert.deepEqual(await recovery.write(input,'csrf'),result);
 assert.deepEqual(h.events,['POST','OUTCOME']);assert.equal(recovery.pending(),null);
});

test('unbound first denial and lost response retain the exact pending envelope',async()=>{
 for(const error of [Error('FORBIDDEN'),Error('NETWORK')]){
  const h=harness();h.setSend(async()=>{throw error;});const recovery=h.create();
  await assert.rejects(recovery.write(input,'csrf'));assert.deepEqual(recovery.pending(),input);
  await assert.rejects(recovery.write({...input,requestId:'replacement'},'csrf'));
  assert.deepEqual(h.events,['POST']);
 }
});

test('a lost response is recovered without a second POST and only for the same owner',async()=>{
 const h=harness();h.setSend(async()=>{throw Error('NETWORK');});
 await assert.rejects(h.create().write(input,'csrf'));
 const restored=h.create();assert.deepEqual(await restored.check(),{status:'completed',result});
 assert.equal(restored.pending(),null);assert.deepEqual(h.events,['POST','OUTCOME']);
});

test('unbound or wrongly owned outcomes and owner changes never erase the pending command',async()=>{
 for(const mode of ['unbound','actor','owner-switch'] as const){
  const h=harness();
  h.setOutcome(async value=>{
   if(mode==='owner-switch')h.setOwns(false);
   if(mode==='unbound')return {status:'completed',result};
   const receipt=await bound(value);return mode==='actor'?{...receipt,actorId:'bob'}:receipt;
  });
  const recovery=h.create();await assert.rejects(recovery.write(input,'csrf'));h.setOwns(true);
  assert.deepEqual(recovery.pending(),input);
 }
});

test('an authenticated bound rejection settles before reporting the error',async()=>{
 const h=harness();h.setSend(async()=>{throw Object.assign(Error('conflict'),{outcome:'rejected'});});
 h.setOutcome(value=>bound(value,'rejected'));const recovery=h.create();
 await assert.rejects(recovery.write(input,'csrf'),{code:'CONFLICT'});
 assert.equal(recovery.pending(),null);assert.deepEqual(h.events,['POST','OUTCOME']);
});

test('retry checks the authenticated unfinished result before resending the same envelope',async()=>{
 const h=harness();let posts=0;h.setSend(async value=>{assert.deepEqual(value,input);if(posts++===0)throw Error('NETWORK');return result;});
 let checks=0;h.setOutcome(async value=>++checks===1?{status:'unfinished',requestId:value.requestId,...owner}:bound(value));
 const recovery=h.create();await assert.rejects(recovery.write(input,'csrf'));assert.deepEqual(await recovery.retry('csrf'),result);
 assert.deepEqual(h.events,['POST','OUTCOME','POST','OUTCOME']);
});

test('corrupted stored settlement cannot authorize a replacement request',async()=>{
 const h=harness();await h.create().write(input,'csrf');
 const side=recoverySidecarKey(key),record=JSON.parse(h.data.getItem(side)!);record.receipt.commandHash='b'.repeat(64);h.data.setItem(side,JSON.stringify(record));
 const count=h.events.length;await assert.rejects(h.create().write({...input,requestId:'request-002'},'csrf'));
 assert.equal(h.events.length,count);
});

test('retry never dispatches if its durable journal disappears during the outcome request',async()=>{
 const h=harness();let sends=0;h.setSend(async()=>{sends++;throw Error('NETWORK');});
 const recovery=h.create();await assert.rejects(recovery.write(input,'csrf'));
 h.setOutcome(async value=>{
  h.data.values.delete(key);h.data.values.delete(recoverySidecarKey(key));
  return {status:'unfinished',requestId:value.requestId,...owner};
 });
 await assert.rejects(recovery.retry('csrf'));assert.equal(sends,1);
});

test('checking an empty journal is a read-only unfinished result',async()=>{
 const h=harness();assert.deepEqual(await h.create().check(),{status:'unfinished'});assert.deepEqual(h.events,[]);
});

test('a journal error cannot be reclassified as a server rejection',async()=>{
 let persisted=false,outcomes=0,sends=0;
 const fault=Object.assign(Error('STORAGE_FAULT'),{outcome:'rejected'});
 const journal={read:()=>{if(persisted)throw fault;return null;},adopt:()=>null,persist:()=>{persisted=true;},settle:()=>{},
  settlement:()=>null,confirmSettlement:()=>{}};
 const recovery=createBoundRecovery<Envelope,typeof result>({key,owns:()=>true,lock,parse,journal,
  send:async()=>{sends++;return result;},outcome:async()=>{outcomes++;return {};},digest:value=>envelopeDigest('period',value),
  verify:async()=>{throw Error('unused');},isUnfinished:()=>false,rejectedError:()=>Error('rejected'),unknownError:()=>Error('unknown')});
 await assert.rejects(recovery.write(input,'csrf'),error=>error===fault);assert.equal(sends,0);assert.equal(outcomes,0);
});

test('a stored settlement must still be authorized by the server before a new request',async()=>{
 const h=harness();await h.create().write(input,'csrf');
 h.setOutcome(async()=>{throw Error('CURRENT_AUTHORIZATION_REVOKED');});
 const posts=h.events.filter(event=>event==='POST').length;
 await assert.rejects(h.create().write({...input,requestId:'request-002'},'csrf'));
 assert.equal(h.events.filter(event=>event==='POST').length,posts);
});

test('reviewing a stored settlement rechecks the bound result without sending',async()=>{
 const h=harness();await h.create().write(input,'csrf');const posts=h.events.filter(event=>event==='POST').length;
 assert.deepEqual(await h.create().reviewSettlement(),{envelope:input,status:'completed',result});
 assert.equal(h.events.filter(event=>event==='POST').length,posts);assert.deepEqual(h.events,['POST','OUTCOME','OUTCOME']);
 const rejected=harness();rejected.setSend(async()=>{throw Object.assign(Error('conflict'),{outcome:'rejected'});});rejected.setOutcome(value=>bound(value,'rejected'));
 await assert.rejects(rejected.create().write(input,'csrf'),{code:'CONFLICT'});
 assert.deepEqual(await rejected.create().reviewSettlement(),{envelope:input,status:'rejected',error:{code:'CONFLICT',status:409}});
});

test('settlement review never infers success from missing, pending, corrupted, or revoked evidence',async()=>{
 const empty=harness();assert.equal(await empty.create().reviewSettlement(),null);assert.deepEqual(empty.events,[]);
 const pending=harness();pending.setSend(async()=>{throw Error('NETWORK');});await assert.rejects(pending.create().write(input,'csrf'));
 await assert.rejects(pending.create().reviewSettlement());assert.deepEqual(pending.create().pending(),input);
 for(const mode of ['tampered','revoked','owner-switch','replaced'] as const){
  const h=harness();await h.create().write(input,'csrf');const side=recoverySidecarKey(key),before=h.data.getItem(side)!;
  if(mode==='tampered'){const record=JSON.parse(before);record.receipt.commandHash='b'.repeat(64);h.data.setItem(side,JSON.stringify(record));}
  if(mode==='revoked')h.setOutcome(async()=>{throw Error('REVOKED');});
  if(mode==='owner-switch')h.setOutcome(async value=>{h.setOwns(false);return bound(value);});
  if(mode==='replaced')h.setOutcome(async value=>{h.data.setItem(side,before+' ');return bound(value);});
  await assert.rejects(h.create().reviewSettlement());
  assert.equal(h.events.filter(event=>event==='POST').length,1);
 }
});
