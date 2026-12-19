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
  await t.test('each absent BAU and KPI period table makes its runtime connection unready',async()=>{
   for(const [dependency,tables] of [
    ['pm',['bau_schedules','bau_schedule_versions','bau_occurrences','bau_receipts']],
    ['kpi',['kpi_period_cycles','kpi_period_measurements','kpi_period_publications','kpi_period_receipts','kpi_period_audit']],
   ] as const){
    for(const table of tables){
     await f.admin.query(`alter table pm_workspace.${table} rename to ${table}_unavailable`);
     try{
      const evidence:Record<string,unknown>[]=[];
      assert.equal(await check('sidecar-missing',entry=>evidence.push(entry)),false,table);
      assert.ok(evidence.some(entry=>entry.dependency===dependency&&entry.errorCode==='MIGRATION_REQUIRED'),table);
     }finally{await f.admin.query(`alter table pm_workspace.${table}_unavailable rename to ${table}`);}
    }
   }
  });
  await t.test('PM readiness still requires private Issue SELECT without loading documents',async()=>{
   await f.admin.query('revoke select on pm_workspace.pm_issue_records from pm_workspace_writer');
   try{
    const evidence:Record<string,unknown>[]=[];
    assert.equal(await check('issue-denied',entry=>evidence.push(entry)),false);
    assert.ok(evidence.some(entry=>entry.dependency==='pm'&&entry.errorCode==='42501'));
   }finally{await f.admin.query('grant select on pm_workspace.pm_issue_records to pm_workspace_writer');}
   assert.equal(await check('restored',()=>{}),true);
  });
  await t.test('KPI runtime requires SELECT privileges on every authority lookup',async()=>{
   for(const table of ['pm_members','pm_workspace_roles','pm_team_memberships','pm_project_teams','pm_access_cutover']){
    await f.admin.query(`revoke select on pm_workspace.${table} from pm_kpi_server`);
    try{
     const evidence:Record<string,unknown>[]=[];
     assert.equal(await check('authority-denied',entry=>evidence.push(entry)),false,table);
     assert.ok(evidence.some(entry=>entry.dependency==='kpi'&&entry.errorCode==='42501'),table);
    }finally{await f.admin.query(`grant select on pm_workspace.${table} to pm_kpi_server`);}
   }
  });
  await t.test('either dependency refusing connections is unready',async()=>{
   const unavailable=new URL(f.runtimeUrl);unavailable.port='1';
   assert.equal(await createReadiness({...cfg,controlUrl:unavailable.href},factory)('pm-down',()=>{}),false);
   assert.equal(await createReadiness({...cfg,kpiUrl:unavailable.href},factory)('kpi-down',()=>{}),false);
  });
 }finally{await Promise.all(clients.map(c=>c.end().catch(()=>{})));await f.admin.query(`drop role ${pmLogin}`);await f.close();}
});
