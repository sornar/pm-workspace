import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from 'pg';
import {postgresFixture} from './support/postgres-fixture.ts';
import {createReadiness,type ProbeClient} from '../server/readiness.ts';

test('readiness probes actual schemas through separate least-privilege runtime logins',async t=>{
 const f=await postgresFixture(),pmUrl=new URL(f.runtimeUrl),pmLogin=pmUrl.username+'_pm',password=pmUrl.password;
 assert.match(pmLogin,/^pm_test_[a-f0-9]+_pm$/);assert.match(password,/^[a-f0-9]+$/);
 await f.admin.query(`create role ${pmLogin} login password '${password}' nosuperuser nocreatedb nocreaterole inherit nobypassrls;grant pm_workspace_writer to ${pmLogin};`);
 pmUrl.username=pmLogin;
 const clients:Client[]=[];
 const factory=(url:string):ProbeClient=>{const client=new Client({connectionString:url,ssl:false,connectionTimeoutMillis:1000,statement_timeout:1000});client.on('error',()=>{});clients.push(client);return client;};
 const cfg={mode:'google' as const,controlUrl:pmUrl.href,kpiUrl:f.runtimeUrl,workspaceScopeId:'readiness-fixture'};
 const logs:Record<string,unknown>[]=[],check=createReadiness(cfg,factory);
 try{
  await t.test('missing scoped migration marker reports unready',async()=>{assert.equal(await check('missing',e=>logs.push(e)),false);assert.ok(logs.some(e=>e.errorCode==='MIGRATION_REQUIRED'));});
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'fixture')",[cfg.workspaceScopeId]);
  await t.test('valid schemas ready, including intentional maintenance',async()=>{
   assert.equal(await check('ready',()=>{}),true);
   await f.admin.query(`update pm_workspace.kpi_documents set body='{"readOnly":true}' where kind='system' and id='writes'`);
   assert.equal(await check('maintenance',()=>{}),true);
  });
  await t.test('disabled enforcement trigger is not ready',async()=>{
   await f.admin.query('alter table public.kpis disable trigger pm_kpi_active_team');assert.equal(await check('trigger',()=>{}),false);await f.admin.query('alter table public.kpis enable trigger pm_kpi_active_team');
  });
  await t.test('missing write gate is not ready',async()=>{
   await f.admin.query("delete from pm_workspace.kpi_documents where kind='system' and id='writes'");assert.equal(await check('gate',()=>{}),false);
   await f.admin.query(`insert into pm_workspace.kpi_documents(kind,id,body) values('system','writes','{"readOnly":false}')`);
  });
  await t.test('missing PM table fails while liveness need not access data',async()=>{
   await f.admin.query('alter table pm_workspace.pm_tasks rename to pm_tasks_unavailable');assert.equal(await check('table',()=>{}),false);await f.admin.query('alter table pm_workspace.pm_tasks_unavailable rename to pm_tasks');
  });
  await t.test('either dependency refusing connections is unready',async()=>{
   const unavailable=new URL(f.runtimeUrl);unavailable.port='1';
   assert.equal(await createReadiness({...cfg,controlUrl:unavailable.href},factory)('pm-down',()=>{}),false);
   assert.equal(await createReadiness({...cfg,kpiUrl:unavailable.href},factory)('kpi-down',()=>{}),false);
  });
 }finally{await Promise.all(clients.map(c=>c.end().catch(()=>{})));await f.admin.query(`drop role ${pmLogin}`);await f.close();}
});
