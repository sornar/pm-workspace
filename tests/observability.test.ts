import {issueSession} from '../server/auth.ts';
import {requestRoute} from '../server/observability.ts';
import {DemoKpiStore} from '../server/kpi-store.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApiHandler} from '../server/http.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {fixture,envelope} from './fixtures.ts';
async function harness(ready:boolean,broken=false){
 const logs:Record<string,unknown>[]=[],cfg={mode:'google' as 'google'|'demo',origin:'http://127.0.0.1',secret:'test-secret-longer-than-thirty-two-characters',googleClientId:'test'};
 const repo=new Repository(new MemoryStore(fixture()));if(broken)repo.read=async()=>{throw Error('password=secret; token=private');};
 const handler=createApiHandler(cfg,repo,undefined,new DemoKpiStore(),undefined,{readiness:async()=>ready,log:entry=>logs.push(entry)});
 const server=createServer((req,res)=>void handler(req,res));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));cfg.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 return {logs,cfg,request:(path:string)=>fetch(cfg.origin+path,{headers:{'X-Request-ID':'spoofed'}}),close:()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());})};
}
test('HTTP readiness is public aggregate only; liveness remains healthy independently',async()=>{
 for(const ready of [true,false]){const h=await harness(ready);try{
  const r=await h.request('/api/ready'),body=await r.json();assert.equal(r.status,ready?200:503);assert.deepEqual(Object.keys(body).sort(),['ok','requestId']);assert.equal(body.ok,ready);assert.equal(body.requestId,r.headers.get('x-request-id'));assert.notEqual(body.requestId,'spoofed');assert.equal(r.headers.get('cache-control'),'no-store');
  const live=await h.request('/api/health');assert.equal(live.status,200);assert.deepEqual(await live.json(),{ok:true,mode:'google'});assert.equal(h.logs[0].route,'/api/ready');assert.equal(h.logs[0].status,ready?200:503);
 }finally{await h.close();}}
});
test('unexpected failures emit sanitized correlation context and never exception messages',async()=>{
 const h=await harness(true,true);h.cfg.mode='demo';try{
  const r=await h.request('/api/auth/config?secret=private');assert.equal(r.status,500);await r.text();assert.equal(h.logs[0].errorCode,'INTERNAL');assert.equal(h.logs[0].route,'/api/auth/config');assert.ok(!JSON.stringify(h.logs).includes('private'));assert.ok(!JSON.stringify(h.logs).includes('password'));
 }finally{await h.close();}
});
test('validated durable IDs correlate failed commands, invalid IDs and raw operation values do not leak',async()=>{
 const h=await harness(true);try{
  const session=issueSession(fixture().members[0],h.cfg.secret);
  const post=async(path:string,body:unknown)=>{const response=await fetch(h.cfg.origin+path,{method:'POST',headers:{Origin:h.cfg.origin,Cookie:'pm_session='+session.token,'Content-Type':'application/json','X-CSRF-Token':session.claims.csrf},body:JSON.stringify(body)});await response.text();return response;};
  assert.equal((await post('/api/kpi/commands',{requestId:'valid-request-123',command:{type:'user secret content'}})).status,400);
  assert.equal(h.logs.at(-1)?.durableRequestId,'valid-request-123');assert.equal(h.logs.at(-1)?.operation,'kpi_command');assert.ok(!JSON.stringify(h.logs).includes('user secret content'));
  assert.equal((await post('/api/kpi/commands',{requestId:'invalid id private',command:{type:'save'}})).status,400);assert.equal(h.logs.at(-1)?.durableRequestId,undefined);
  assert.equal((await post('/api/commands',envelope({type:'UPDATE_TASK',id:'task1',version:999,patch:{title:'private task body'}} ,'pm-request-123'))).status,409);
  assert.equal(h.logs.at(-1)?.operation,'UPDATE_TASK');assert.equal(h.logs.at(-1)?.durableRequestId,'pm-request-123');assert.ok(!JSON.stringify(h.logs).includes('private task body'));
 }finally{await h.close();}
});

test('FTE request paths use explicit bounded observability labels',()=>{
 for(const route of ['/api/fte/summary','/api/fte/member','/api/fte/task','/api/fte/reviews','/api/fte/requests'])assert.equal(requestRoute(route),route);
 assert.equal(requestRoute('/api/fte/private-member-note'),'unknown');
});

test('private preferences read route has a bounded label',()=>{assert.equal(requestRoute('/api/preferences'),'/api/preferences');assert.equal(requestRoute('/api/preferences/private'),'unknown');});

test('operational focus read routes have bounded labels',()=>{
 for(const route of ['/api/actions','/api/search','/api/tasks'])assert.equal(requestRoute(route),route);
 assert.equal(requestRoute('/api/search/private-query'),'unknown');
 assert.equal(requestRoute('/api/tasks/private'),'unknown');
});

test('automation routes use explicit bounded observability labels',()=>{
 for(const route of ['/api/notifications','/api/automation/rules','/api/automation/endpoints','/api/internal/automation/tick','/api/internal/automation/deliver'])assert.equal(requestRoute(route),route);
 assert.equal(requestRoute('/api/internal/automation/private'),'unknown');
});

test('supported dispatcher routes have exact bounded labels, including bootstrap and provisioning',()=>{
 const supported=[
  '/api/health','/api/ready','/api/auth/status','/api/auth/config','/api/auth/demo','/api/auth/google','/api/auth/logout',
  '/api/bootstrap','/api/task-context','/api/project-review','/api/data','/api/activity','/api/actions','/api/outcomes','/api/portfolio','/api/search','/api/tasks','/api/preferences',
  '/api/notifications','/api/automation/rules','/api/automation/endpoints','/api/internal/automation/tick','/api/internal/automation/deliver',
  '/api/provisioning','/api/internal/provisioning/google-groups/sync','/api/commands',
  '/api/fte/summary','/api/fte/actual-detail','/api/fte/member','/api/fte/task','/api/fte/reviews','/api/fte/requests',
  '/api/kpi/session','/api/kpi/commands','/api/kpi/outcome','/api/kpi/audit','/api/kpi/archives','/api/kpi/imports','/api/kpi/teams','/api/kpi/records','/api/kpi/delete'
 ];
 for(const route of supported){
  assert.equal(requestRoute(route),route,route);
  assert.equal(requestRoute(route+'/private-id'),'unknown',route+' must not match arbitrary suffixes');
 }
 assert.equal(requestRoute('/api/bootstrap/private'),'unknown');
 assert.equal(requestRoute('/api/portfolio/private'),'unknown');
 assert.equal(requestRoute('/api/private-member-id'),'unknown');
 assert.equal(requestRoute('/api/kpi-app/script.js'),'/api/kpi-app/*');
 assert.equal(requestRoute('/api/scim/v2/Users/private-member-id'),'/api/scim/v2/*');
});

test('new read route failures log bounded paths without query or private identifiers',async()=>{
 const h=await harness(true);try{
  for(const route of ['/api/bootstrap','/api/task-context','/api/portfolio','/api/fte/actual-detail','/api/provisioning']){
   const response=await h.request(route+'?secret=private-query-content');
   await response.text();
   assert.ok([400,401].includes(response.status),'query validation or authentication must reject the read');
   assert.equal(h.logs.at(-1)?.route,route);
  }
  const unknown=await h.request('/api/bootstrap/private-member-id?secret=private-query-content');await unknown.text();
  assert.equal(h.logs.at(-1)?.route,'unknown');
  const serialized=JSON.stringify(h.logs);
  assert.ok(!serialized.includes('private-query-content'));
  assert.ok(!serialized.includes('private-member-id'));
 }finally{await h.close();}
});
