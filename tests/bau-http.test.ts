import test from 'node:test';
import assert from 'node:assert/strict';
import {recurringBauRoute} from '../server/bau-http.ts';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {BauService,MemoryBauStore} from '../server/bau-service.ts';
import {fixture} from './fixtures.ts';

test('BA1 HTTP contract enforces method and bounded validated route',()=>{
 assert.deepEqual(recurringBauRoute('GET',new URL('http://local/api/recurring-bau')), {kind:'list'});
 assert.deepEqual(recurringBauRoute('GET',new URL('http://local/api/recurring-bau/schedule-a/preview?start=2026-10-12&endExclusive=2026-10-20')),{kind:'preview',id:'schedule-a',window:{start:'2026-10-12',endExclusive:'2026-10-20'}});
 assert.deepEqual(recurringBauRoute('POST',new URL('http://local/api/recurring-bau/commands')),{kind:'command'});
 assert.throws(()=>recurringBauRoute('GET',new URL('http://local/api/recurring-bau?teamId=SECRET&teamId=VISIBLE')));
 assert.throws(()=>recurringBauRoute('GET',new URL('http://local/api/recurring-bau/schedule-a/preview?start=2026-10-20&endExclusive=2026-10-12')));
 assert.throws(()=>recurringBauRoute('POST',new URL('http://local/api/recurring-bau/schedule-a/preview')));
});

test('BA1 HTTP rechecks current Google subject for reads and writes',async()=>{
 const state=fixture(),actor=state.members.find(row=>row.id==='alice')!;
 const store=new MemoryBauStore(state,'bau-http-security');
 const cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'bau-http-security-test-secret-longer-than-32',googleClientId:'test'};
 const repository=new Repository(new MemoryStore(state));
 const handler=createApiHandler(cfg,repository,undefined,undefined,undefined,{log:()=>{}},{recurringBau:new BauService(store,cfg.secret)});
 const server=createServer((req,res)=>{void handler(req,res);});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const session=issueSession(actor,cfg.secret);
 const request=(method:'GET'|'POST'='GET',path='/api/recurring-bau',payload?:unknown)=>fetch(cfg.origin+path,{
  method,headers:{Cookie:'pm_session='+session.token,Origin:cfg.origin,'Content-Type':'application/json',
   'X-CSRF-Token':session.claims.csrf},
  ...(payload===undefined?{}:{body:JSON.stringify(payload)})
 });
 try{
  assert.equal((await request()).status,200);
  store.mutateState(current=>{current.members.find(row=>row.id==='alice')!.googleSub='different-google-subject';});
  assert.equal((await request()).status,403,'a live schedule read must reject a stale subject');
  assert.equal((await request('POST','/api/recurring-bau/commands',{
   requestId:'session-identity-regression-001',command:{type:'SAVE_BAU_SCHEDULE',definition:{}}
  })).status,403,'a stale subject must be rejected before validating or writing the BAU command');
 }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
