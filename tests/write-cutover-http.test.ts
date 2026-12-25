import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import {issueSession} from '../server/auth.ts';
import type {BauService} from '../server/bau-service.ts';
import {createApiHandler,type ApiConfig,type ApiServices} from '../server/http.ts';
import type {KpiPeriodService} from '../server/kpi-period-service.ts';
import {ScimService} from '../server/scim.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {DomainError} from '../src/domain/validation.ts';
import {fixture} from './fixtures.ts';

const origin='https://fixture.example.invalid',canonical=new URL(origin).host,generated='fixture-branch.vercel.app';
const config:ApiConfig={mode:'demo',origin,secret:'synthetic-write-cutover-session-secret',googleClientId:'',cronHost:generated,cronSecret:'synthetic-cron-authority'};

async function harness(writeCutoverHold:boolean,services:ApiServices={}){
 const state=fixture(),store=new MemoryStore(state),repository=new Repository(store);
 const session=issueSession(state.members[0],config.secret),logs:Record<string,unknown>[]=[],calls={limiter:0};
 const handler=createApiHandler({...config,writeCutoverHold},repository,undefined,undefined,{
  consume:async()=>{calls.limiter++;},
 },{log:entry=>logs.push(entry)},{scim:new ScimService(repository),...services});
 const server=createServer((req,res)=>{void handler(req,res);});
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 return {
  client:(method:string,path:string,host=canonical,body?:string)=>new Promise<{status:number;cache:string|undefined;type:string|undefined;body:string}>((resolve,reject)=>{
   const req=request({hostname:'127.0.0.1',port:(server.address() as AddressInfo).port,method,path,
    headers:{host,...(!path.startsWith('/api/scim/')&&!path.startsWith('/api/internal/')?{origin}:{}),
     cookie:'pm_session='+session.token,'x-csrf-token':session.claims.csrf,
     'content-type':'application/json',authorization:'Bearer '+config.cronSecret}},res=>{
    const chunks:Buffer[]=[];
    res.on('data',chunk=>chunks.push(chunk));
    res.on('end',()=>resolve({status:res.statusCode!,cache:res.headers['cache-control'],type:res.headers['content-type'],body:Buffer.concat(chunks).toString()}));
   });
   req.on('error',reject);
   req.end(body);
  }),
  read:()=>repository.read(),calls,logs,
  close:()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}),
 };
}

test('opt-in HTTP hold protects affected routes on this instance before application dispatch',async()=>{
 let ticks=0,syncs=0;
 const h=await harness(true,{
  automationRuntime:{tick:async()=>{ticks++;throw Error('unexpected automation dispatch');}},
  googleGroups:{sync:async()=>{syncs++;throw Error('unexpected provisioning dispatch');}} as unknown as NonNullable<ApiServices['googleGroups']>,
 });
 try{
  const before=await h.read();
  const routes=[
   ['POST','/api/project-review/brief'],
   ['POST','/api/commands'],['POST','/api/kpi/commands'],['POST','/api/kpi/records'],['POST','/api/kpi/delete'],
   ['POST','/api/kpi-periods/commands'],['POST','/api/kpi-periods/outcome/check'],['POST','/api/recurring-bau/commands'],
   ['GET','/api/kpi/outcome?requestId=held-01'],['GET','/api/kpi-periods/outcome/held-01'],
   ['GET','/api/recurring-bau/outcome/held-01'],['GET','/api/auth/status'],['POST','/api/auth/google'],['POST','/api/auth/demo'],
   ['GET','/api/scim/v2/Users'],['POST','/api/scim/v2/Users'],['PATCH','/api/scim/v2/Users/user'],
   ['HEAD','/api/scim/v2/Groups'],['OPTIONS','/api/scim/v2/Groups'],
   ['GET','/api/internal/automation/tick'],['POST','/api/internal/automation/tick'],
   ['GET','/api/internal/provisioning/google-groups/sync'],['POST','/api/internal/provisioning/google-groups/sync'],
  ];
  for(const [method,path] of routes){
   for(const host of [canonical,generated]){
    const response=await h.client(method,path,host,method==='POST'?'malformed payload':undefined);
    assert.deepEqual(response,{status:503,cache:'no-store',type:undefined,body:''},`${method} ${host}${path}`);
   }
  }
  assert.equal(h.logs.filter(row=>row.errorCode==='WRITE_CUTOVER_HELD').length,routes.length*2);
  assert.deepEqual(await h.read(),before);
  assert.deepEqual([h.calls.limiter,ticks,syncs],[0,0,0]);
 }finally{await h.close();}
});

test('hold leaves ordinary reads and the read-only previews under their existing router',async()=>{
 const previews={
  forSession(){return this;},
  previewDefinition:async()=>({preview:'definition'}),
  previewFuture:async()=>({preview:'future'}),
 } as unknown as BauService;
 const period={previewBackfill:async()=>({preview:'period'})} as unknown as KpiPeriodService;
 const h=await harness(true,{recurringBau:previews,kpiPeriods:period});
 try{
  for(const path of ['/api/health','/api/ready','/api/kpi/session','/api/auth/config']){
   assert.equal((await h.client('GET',path)).status,200,path);
  }
  assert.equal((await h.client('POST','/api/auth/logout')).status,200);
  const window={start:'2026-12-01',endExclusive:'2026-12-02'};
  for(const [path,payload,expected] of [
   ['/api/recurring-bau/definition-preview',{definition:{},window},'definition'],
   ['/api/recurring-bau/fixture-schedule/future-preview',{version:1,effectiveFrom:'2026-12-01',changes:{},window},'future'],
   ['/api/kpi-periods/backfill/preview',{},'period'],
  ] as const){
   const response=await h.client('POST',path,canonical,JSON.stringify(payload));
   assert.equal(response.status,200,path);
   assert.deepEqual(JSON.parse(response.body),{preview:expected});
  }
  assert.equal((await h.client('GET','/api/health',generated)).status,403);
  assert.equal((await h.client('GET','/api/scim/v2')).status,404);
  assert.equal((await h.client('GET','/api/recurring-bau/outcome-other/extra')).status,404);
 }finally{await h.close();}
});

test('disabled hold keeps existing errors while durable held errors use empty 503',async()=>{
 let code='WRITE_CUTOVER_HELD';
 const kpiPeriods={
  execute:async()=>{throw new DomainError(code,'Synthetic durable KPI response',503);},
 } as unknown as KpiPeriodService;
 const h=await harness(false,{kpiPeriods});
 try{
  const command='/api/kpi-periods/commands';
  assert.deepEqual(await h.client('POST',command,canonical,'{}'),{status:503,cache:'no-store',type:undefined,body:''});
  code='DEPENDENCY_UNAVAILABLE';
  const ordinary=await h.client('POST',command,canonical,'{}');
  assert.equal(ordinary.status,503);
  assert.equal(JSON.parse(ordinary.body).error.code,code);
  const legacy=await h.client('POST','/api/kpi/records',canonical,'{}');
  assert.equal(legacy.status,400);
  assert.equal(JSON.parse(legacy.body).error.code,'VERSION_REQUIRED');
  assert.equal((await h.client('POST','/api/commands',generated,'{}')).status,403);
  const scim=await h.client('OPTIONS','/api/scim/v2/Users');
  assert.equal(scim.status,405);
  assert.equal(h.calls.limiter,1);
 }finally{await h.close();}
});
