import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiError} from '../src/lib/client.ts';
import {getKpiPeriods,getKpiPeriod,getKpiPeriodHistory,getKpiPeriodOutcome,getKpiPeriodBoundOutcome,sendKpiPeriodCommand} from '../src/lib/kpi-period-client.ts';

import * as periodClient from '../src/lib/kpi-period-client.ts';

test('KP1 client sends the original full envelope to the authenticated bound outcome endpoint',async()=>{
 const original=globalThis.fetch;let path='',options:RequestInit|undefined;
 const envelope={requestId:'same-request-001',cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE' as const,version:2}};
 globalThis.fetch=async(input,init)=>{path=String(input);options=init;return Response.json({status:'unfinished',requestId:envelope.requestId,actorId:'alice',workspaceId:'workspace'});};
 try{
  await getKpiPeriodBoundOutcome(envelope,'csrf-token');
  assert.equal(path,'/api/kpi-periods/outcome/check');assert.equal(options?.method,'POST');
  assert.equal(new Headers(options?.headers).get('X-CSRF-Token'),'csrf-token');
  assert.deepEqual(JSON.parse(String(options?.body)),envelope);assert.equal(options?.credentials,'same-origin');assert.equal(options?.cache,'no-store');
 }finally{globalThis.fetch=original;}
});

test('KP1 client: private editor and creation catalog use cancellable authenticated no-store reads',async()=>{
 const original=globalThis.fetch,control=new AbortController(),seen:Array<{url:string;options?:RequestInit}>=[];
 globalThis.fetch=async(input,options)=>{seen.push({url:String(input),options});return Response.json({sourceState:'ready'});};
 try{
  await periodClient.getKpiPeriodEditor('cycle-a',control.signal);
  await periodClient.getKpiPeriodCatalog({teamId:'TEAM_A',limit:5,offset:10},control.signal);
  assert.deepEqual(seen.map(row=>row.url),['/api/kpi-periods/cycle-a/editor','/api/kpi-periods/catalog?teamId=TEAM_A&limit=5&offset=10']);
  for(const row of seen){assert.equal(row.options?.signal,control.signal);assert.equal(row.options?.cache,'no-store');assert.equal(row.options?.credentials,'same-origin');assert.equal(row.options?.body,undefined);}
 }finally{globalThis.fetch=original;}
});

test('KP1 client: backfill access uses an authenticated no-store read without sending draft contents',async()=>{
 const original=globalThis.fetch,control=new AbortController();let url='',init:RequestInit|undefined;
 globalThis.fetch=async(input,options)=>{url=String(input);init=options;return Response.json({teamId:'TEAM_A',sourceState:'ready'});};
 try{
  assert.deepEqual(await periodClient.getKpiBackfillAccess('TEAM_A',control.signal),{teamId:'TEAM_A',sourceState:'ready'});
  assert.equal(url,'/api/kpi-periods/backfill/access?teamId=TEAM_A');assert.equal(init?.method,undefined);assert.equal(init?.body,undefined);
  assert.equal(init?.signal,control.signal);assert.equal(init?.credentials,'same-origin');assert.equal(init?.cache,'no-store');
  for(const invalid of [{teamId:'TEAM_B',sourceState:'ready'},{teamId:'TEAM_A',sourceState:'stale'},{teamId:'TEAM_A',sourceState:'ready',extra:true},null]){
   globalThis.fetch=async()=>Response.json(invalid);await assert.rejects(periodClient.getKpiBackfillAccess('TEAM_A'),{code:'INVALID_RESPONSE'});
  }
 }finally{globalThis.fetch=original;}
});

// Exercise the client transport contract; no domain or permission behavior is mocked here.
test('KP1 client: scoped GETs preserve filters, no-store, same-origin credentials and cancellation',async()=>{
 const original=globalThis.fetch,seen:Array<{path:string;options?:RequestInit}>=[];
 const control=new AbortController();
 globalThis.fetch=async(input,options)=>{seen.push({path:String(input),options});return Response.json({sourceState:'ready'});};
 try{
  await getKpiPeriods({teamId:'TEAM_A',month:'2026-10',limit:5,offset:0},control.signal);
  await getKpiPeriod('cycle-a',control.signal);await getKpiPeriodHistory('cycle-a',control.signal);
  await getKpiPeriodOutcome('stable-request-001',control.signal);
  assert.equal(seen[0].path,'/api/kpi-periods?teamId=TEAM_A&month=2026-10&limit=5&offset=0');
  assert.deepEqual(seen.slice(1).map(x=>x.path),['/api/kpi-periods/cycle-a','/api/kpi-periods/cycle-a/history','/api/kpi-periods/outcome/stable-request-001']);
  for(const request of seen){assert.equal(request.options?.signal,control.signal);assert.equal(request.options?.credentials,'same-origin');assert.equal(request.options?.cache,'no-store');}
 }finally{globalThis.fetch=original;}
});
test('KP1 client: a transport failure never retries or replaces the stable write request',async()=>{
 const original=globalThis.fetch;let calls=0,body='',csrf='';
 globalThis.fetch=async(_input,options)=>{calls++;body=String(options?.body);csrf=new Headers(options?.headers).get('X-CSRF-Token')??'';throw TypeError('Network response lost');};
 const envelope={requestId:'same-request-001',cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE' as const,version:2}};
 try{
  await assert.rejects(sendKpiPeriodCommand(envelope,'csrf-token'),(error:unknown)=>error instanceof ApiError&&error.outcome==='unknown');
  assert.equal(calls,1);assert.deepEqual(JSON.parse(body),envelope);assert.equal(csrf,'csrf-token');
 }finally{globalThis.fetch=original;}
});
test('KP1 client: definite rejection remains definite and failed reads never return empty data',async()=>{
 const original=globalThis.fetch;
 try{
  globalThis.fetch=async()=>Response.json({error:{code:'FORBIDDEN',message:'Current Team cannot edit'}},{status:403});
  await assert.rejects(sendKpiPeriodCommand({requestId:'denied-request',cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE',version:2}},'csrf'),
   (error:unknown)=>error instanceof ApiError&&error.status===403&&error.outcome!=='unknown');
  globalThis.fetch=async()=>Response.json({error:{code:'DEPENDENCY_UNAVAILABLE',message:'Unavailable'}},{status:503});
  await assert.rejects(getKpiPeriods({}),{code:'DEPENDENCY_UNAVAILABLE'});
  globalThis.fetch=async()=>new Response('broken JSON',{status:200});
  await assert.rejects(sendKpiPeriodCommand({requestId:'uncertain-request',cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE',version:2}},'csrf'),
   (error:unknown)=>error instanceof ApiError&&error.outcome==='unknown');
 }finally{globalThis.fetch=original;}
});
