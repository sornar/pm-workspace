import test from 'node:test';
import assert from 'node:assert/strict';
import * as client from '../src/lib/recurring-bau-client.ts';
import {ApiError} from '../src/lib/client.ts';

async function withFetch(work:(calls:Array<{url:string;init?:RequestInit}>,reply:(status:number,body:unknown)=>void)=>Promise<void>){
 const original=globalThis.fetch,calls:Array<{url:string;init?:RequestInit}>=[];let status=200,body:unknown={};
 globalThis.fetch=async(input,init)=>{calls.push({url:String(input),init});return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});};
 try{await work(calls,(next,value)=>{status=next;body=value;});}finally{globalThis.fetch=original;}
}

test('BAU client sends the exact original envelope to the bound outcome endpoint',async()=>{
 await withFetch(async(calls,reply)=>{
  const input={requestId:'request-bound-001',command:{type:'SET_BAU_SCHEDULE_STATE' as const,scheduleId:'schedule-a',version:2,status:'PAUSED' as const}};
  reply(200,{status:'unfinished',requestId:input.requestId,actorId:'alice',workspaceId:'workspace'});
  await client.getRecurringBauBoundOutcome(input,'csrf');
  assert.equal(calls[0].url,'/api/recurring-bau/outcome/check');assert.equal(calls[0].init?.method,'POST');
  assert.equal(new Headers(calls[0].init?.headers).get('X-CSRF-Token'),'csrf');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)),input);assert.equal(calls[0].init?.cache,'no-store');
 });
});

test('BA1 client carries exact scoped filters, cursors, read-only POST body and AbortSignal',async()=>{
 await withFetch(async(calls)=>{
  const abort=new AbortController();
  await client.getRecurringBau({teamId:'TEAM_A',ownerId:'alice',status:'ACTIVE',limit:12,offset:0},abort.signal);
  const list=new URL(calls[0].url,'http://local.test');
  assert.equal(list.searchParams.get('teamId'),'TEAM_A');assert.equal(list.searchParams.get('offset'),'0');
  assert.equal(calls[0].init?.signal,abort.signal);
  await client.getRecurringBauEditor('TEAM_A',abort.signal);
  assert.equal(calls[1].url,'/api/recurring-bau/context?teamId=TEAM_A');
  await client.getRecurringBauPreview('schedule-a','2026-01-01','2027-01-01',abort.signal,{limit:12,after:'2026-10-01'});
  assert.equal(new URL(calls[2].url,'http://local.test').searchParams.get('after'),'2026-10-01');
  await client.getRecurringBauHistory('schedule-a',{limit:10,offset:2},abort.signal);
  assert.equal(calls[3].url,'/api/recurring-bau/schedule-a/history?limit=10&offset=2');
  const payload={definition:{id:'draft'},window:{start:'2026-10-01',endExclusive:'2026-11-01'}};
  await client.previewRecurringBauDefinition(payload.definition as never,payload.window,'csrf',abort.signal);
  assert.equal(calls[4].init?.method,'POST');assert.equal(new Headers(calls[4].init?.headers).get('X-CSRF-Token'),'csrf');
  assert.deepEqual(JSON.parse(String(calls[4].init?.body)),payload);
  assert.equal(calls[4].init?.signal,abort.signal);
 });
});
test('BA1 client receipt 404 stays unfinished; malformed receipt and denied scope never become completed',async()=>{
 await withFetch(async(_calls,reply)=>{
  reply(404,{error:{code:'NOT_FOUND',message:'No original receipt'}});
  assert.deepEqual(await client.getRecurringBauOutcome('request-a'),{status:'unfinished'});
  reply(200,{action:'STATE',scheduleId:'schedule-a',result:{id:'schedule-a',version:3}});
  assert.deepEqual(await client.getRecurringBauOutcome('request-a'),{status:'completed',result:{id:'schedule-a',version:3}});
  reply(200,null);await assert.rejects(client.getRecurringBauOutcome('request-a'),{code:'INVALID_RESPONSE'});
  reply(403,{error:{code:'FORBIDDEN',message:'Scope changed'}});
  await assert.rejects(client.getRecurringBauOutcome('request-a'),{code:'FORBIDDEN'});
 });
});
test('BA1 client rejects a malformed command before fetch and preserves known versus unknown write outcomes',async()=>{
 await withFetch(async(calls,reply)=>{
  await assert.rejects(client.sendRecurringBauCommand({requestId:'valid-id-001',command:{type:'ADMIN_OVERRIDE'}} as never,'csrf'));
  assert.equal(calls.length,0);
  const envelope={requestId:'same-request-001',command:{type:'SET_BAU_SCHEDULE_STATE' as const,scheduleId:'schedule-a',version:2,status:'PAUSED' as const}};
  reply(403,{error:{code:'FORBIDDEN',message:'Denied'}});
  await assert.rejects(client.sendRecurringBauCommand(envelope,'csrf'),error=>error instanceof ApiError&&error.status===403&&error.outcome!=='unknown');
  reply(503,{error:{code:'DEPENDENCY_UNAVAILABLE',message:'Unavailable',outcome:'unknown'}});
  await assert.rejects(client.sendRecurringBauCommand(envelope,'csrf'),error=>error instanceof ApiError&&error.outcome==='unknown');
  assert.ok(calls.every(call=>JSON.parse(String(call.init?.body)).requestId===envelope.requestId));
 });
});
