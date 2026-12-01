import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApiHandler} from '../server/http.ts';
import {loadConfig} from '../server/config.ts';
import {Repository,MemoryStore} from '../server/store.ts';
import {fixture} from './fixtures.ts';
import type {AutomationRuntime} from '../server/automation-runtime.ts';
import type {GoogleGroupsProvisioner} from '../server/google-groups.ts';

const deployment='smartkpi-reviewed-sornar-s-projects.vercel.app';
const hostedEnv={
 APP_MODE:'google',APP_URL:'https://canonical.example.invalid',VERCEL:'1',VERCEL_URL:deployment,
 SESSION_SECRET:'test-only-cron-host-session-secret-at-least-32-characters',CRON_SECRET:'test-only-cron-authority',
 GOOGLE_CLIENT_ID:'test-client',WORKSPACE_SCOPE_ID:'test-workspace',
 INTEGRATION_ENCRYPTION_KEY:'test-only-integration-encryption-key-at-least-32-characters',
 SUPABASE_DB_URL:'postgresql://workspace:unused@fixture.pooler.supabase.com:6543/postgres',
 SUPABASE_KPI_DB_URL:'postgresql://kpi:unused@fixture.pooler.supabase.com:6543/postgres',
};
test('only provider-backed, exact generated Vercel host is configured for internal cron',()=>{
 assert.equal(loadConfig([],hostedEnv).cronHost,deployment);
 for(const VERCEL of [undefined,''])assert.equal(loadConfig([],{...hostedEnv,VERCEL}).cronHost,undefined);
 assert.throws(()=>loadConfig([],{...hostedEnv,VERCEL:'0'}),/CONFIG: VERCEL must be 1 or unset/);
 assert.equal(loadConfig([],{...hostedEnv,VERCEL_URL:undefined}).cronHost,undefined);
 for(const VERCEL_URL of ['evil.invalid','https://'+deployment,deployment+':443',deployment+'/path',deployment+'@evil.invalid','*.vercel.app','a..vercel.app',' '+deployment,deployment+'.',deployment+',evil.invalid','UPPER.vercel.app']){
  assert.throws(()=>loadConfig([],{...hostedEnv,VERCEL_URL}),/CONFIG: VERCEL_URL/,VERCEL_URL);
 }
});

test('generated deployment host is restricted to authenticated internal cron, preserving browser and SCIM host checks',async()=>{
 const state=fixture();state.provisioning={mode:'GOOGLE_GROUP',version:1,updatedAt:'2026-09-19T03:00:00.000Z',updatedBy:'pm',scimTokenHashes:[],assignments:[],deprovisions:[],users:[],groupMappings:[]};
 const cfg=loadConfig([],hostedEnv);
 let ticks=0,syncs=0;
 const runtime={tick:async()=>{ticks++;return {status:'COMPLETED' as const};}};
 const handler=createApiHandler(cfg,new Repository(new MemoryStore(state)),undefined,undefined,undefined,{log:()=>{}},{automationRuntime:runtime as unknown as AutomationRuntime,googleGroups:{sync:async()=>{syncs++;return {groups:1};}} as unknown as GoogleGroupsProvisioner});
 const server=createServer((req,res)=>{void handler(req,res);});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const call=(path:string,host:string,headers:Record<string,string>={},method='GET')=>new Promise<number>((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port:(server.address() as AddressInfo).port,path,method,headers:{host,...headers}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!));});req.on('error',reject);req.end();
 });
 const authority={authorization:'Bearer '+cfg.cronSecret},tick='/api/internal/automation/tick',sync='/api/internal/provisioning/google-groups/sync';
 try{
  for(const method of ['GET','POST'])assert.equal(await call(tick,deployment,authority,method),200);
  assert.equal(await call(sync,deployment,authority),200);assert.equal(ticks,2);assert.equal(syncs,1);
  const denied:Array<[string,string,Record<string,string>,number,string?]>=[
   [tick,deployment,{},401],[tick,deployment,{authorization:'Bearer wrong'},401],
   [tick,deployment,{...authority,origin:cfg.origin},403],[sync,deployment,{...authority,'sec-fetch-site':'cross-site'},403],
   [tick,'evil.invalid',authority,403],[tick,'other.vercel.app',authority,403],
   [tick,'evil.invalid',{...authority,'x-forwarded-host':deployment},403],
   [tick,deployment+':443',authority,403],['/api/health',deployment,authority,403],
   ['/api/scim/v2/Users',deployment,authority,403],['/api/commands',deployment,authority,403,'POST'],
   [tick+'/',deployment,authority,403],[tick,deployment,authority,403,'PATCH'],
   [tick+'?unexpected=1',deployment,authority,400],
  ];
  for(const [path,host,headers,status,method] of denied)assert.equal(await call(path,host,headers,method),status,path+' '+host);
  assert.equal(ticks,2);assert.equal(syncs,1);
  assert.equal(await call(tick,'canonical.example.invalid',authority),200);assert.equal(ticks,3);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
