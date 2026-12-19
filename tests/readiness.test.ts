import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadiness,type ProbeClient} from '../server/readiness.ts';
import {safeErrorCode,requestRoute} from '../server/observability.ts';
import {PRIVATE_DOCUMENTS} from '../src/domain/private-records.ts';
function client(options:{missing?:string;hang?:boolean;gate?:boolean;fail?:boolean}={}) {
 const queries:string[]=[];let closed=0;
 const value:ProbeClient={connect:async()=>{if(options.fail)throw Error('password secret');},query:async(sql)=>{queries.push(sql);if(options.hang)return new Promise(()=>{});if(options.missing==='fte'&&sql.includes('pm_fte_actual_entries'))throw Object.assign(Error('missing FTE schema'),{code:'42P01'});if(options.missing==='preferences'&&sql.includes('pm_user_preferences'))throw Object.assign(Error('missing preferences schema'),{code:'42P01'});if(options.missing==='automation'&&sql.includes('pm_automation_rules'))throw Object.assign(Error('missing automation schema'),{code:'42P01'});if(options.missing==='automationTeamScope'&&sql.includes('pm_automation_rules')&&sql.includes('team_id'))throw Object.assign(Error('missing automation Team scope'),{code:'42703'});if(options.missing==='access'&&sql.includes('pm_workspace_roles'))throw Object.assign(Error('missing access schema'),{code:'42P01'});if(options.missing?.startsWith('pm_workspace.')&&sql.includes(options.missing))throw Object.assign(Error('missing private schema'),{code:'42P01'});return {rows:sql.includes('pg_trigger')?(options.missing==='trigger'?[]:[{ready:1}]):sql.includes('pm_storage')?(options.missing==='marker'?[]:[{ready:1}]):sql.includes("id='writes'")?(options.missing==='gate'?[]:[{body:{readOnly:options.gate??false}}]):[]};},end:async()=>{closed++;}};
 return {value,queries,get closed(){return closed;}};
}
test('readiness checks both stores without loading state; maintenance is ready',async()=>{
 const pm=client({gate:true}),kpi=client({gate:true}),logs:unknown[]=[];
 const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'existing'},url=>url==='pm'?pm.value:kpi.value);
 assert.equal(await check('correlation',entry=>logs.push(entry)),true);assert.equal(pm.closed,1);assert.equal(kpi.closed,1);
 assert.ok(pm.queries.some(q=>q.includes('pm_storage')));assert.ok(pm.queries.some(q=>q.includes('pm_fte_actual_entries')));assert.ok(kpi.queries.some(q=>q.includes('public.kpis')));assert.ok(pm.queries.every(q=>!q.includes('jsonb_agg')));assert.equal(logs.length,2);
});
test('readiness bounds round trips without skipping any private Issue table',async()=>{
 const pm=client(),kpi=client();
 const cfg={mode:'google' as const,controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'existing'};
 assert.equal(await createReadiness(cfg,url=>url==='pm'?pm.value:kpi.value)('ready',()=>{}),true);
 for(const connection of [pm,kpi]){
  assert.equal(connection.queries.length,3);
  const batch=connection.queries.find(sql=>sql.includes(' union all '));
  assert.ok(batch);
  assert.ok(batch.split(' union all ').every(sql=>sql.endsWith('limit 0) as probe')));
 }
 for(const table of Object.values(PRIVATE_DOCUMENTS)){
  const path='pm_workspace.pm_'+table+' limit 0';
  assert.ok(pm.queries.some(sql=>sql.includes(path)),table);
  assert.ok(!kpi.queries.some(sql=>sql.includes(path)),table);
  const denied=client({missing:'pm_workspace.pm_'+table});
  const check=createReadiness(cfg,url=>url==='pm'?denied.value:client().value);
  assert.equal(await check('no-table',()=>{}),false,table);
 }
});
test('missing marker, missing gate, either dependency failure are unready',async()=>{
 for(const options of [{missing:'marker'},{missing:'trigger'},{missing:'gate'},{fail:true}]){
  for(const target of ['pm','kpi']){if(options.missing==='marker'&&target==='kpi'||options.missing==='trigger'&&target==='pm')continue;
   const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'scope'},url=>client(url===target?options:{}).value);
   assert.equal(await check('id',()=>{}),false);
  }
 }
});
test('missing FTE schema is reported as migration required',async()=>{
 const pm=client({missing:'fte'}),kpi=client(),logs:Record<string,unknown>[]=[];
 const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'scope'},url=>url==='pm'?pm.value:kpi.value);
 assert.equal(await check('fte-missing',entry=>logs.push(entry)),false);
 assert.ok(logs.some(entry=>entry.dependency==='pm'&&entry.errorCode==='MIGRATION_REQUIRED'));
});
test('missing preference schema is reported as migration required',async()=>{
 const pm=client({missing:'preferences'}),kpi=client(),logs:Record<string,unknown>[]=[];
 const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'scope'},url=>url==='pm'?pm.value:kpi.value);
 assert.equal(await check('preferences-missing',entry=>logs.push(entry)),false);
 assert.ok(pm.queries.some(query=>query.includes('pm_user_preferences')));
 assert.ok(logs.some(entry=>entry.dependency==='pm'&&entry.errorCode==='MIGRATION_REQUIRED'));
});
test('missing automation schema is reported as migration required',async()=>{
 const pm=client({missing:'automation'}),kpi=client(),logs:Record<string,unknown>[]=[];
 const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'scope'},url=>url==='pm'?pm.value:kpi.value);
 assert.equal(await check('automation-missing',entry=>logs.push(entry)),false);
 assert.ok(pm.queries.some(query=>query.includes('pm_automation_rules')));
 assert.ok(logs.some(entry=>entry.dependency==='pm'&&entry.errorCode==='MIGRATION_REQUIRED'));
});
test('missing automation Team scope column is reported as migration required',async()=>{
 const pm=client({missing:'automationTeamScope'}),kpi=client(),logs:Record<string,unknown>[]=[];
 const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'scope'},url=>url==='pm'?pm.value:kpi.value);
 assert.equal(await check('automation-team-scope-missing',entry=>logs.push(entry)),false);
 assert.ok(pm.queries.some(query=>query.includes('pm_automation_rules')&&query.includes('team_id')));
 assert.ok(logs.some(entry=>entry.dependency==='pm'&&entry.errorCode==='MIGRATION_REQUIRED'));
});
test('missing access schema is reported as migration required',async()=>{
 const pm=client({missing:'access'}),kpi=client(),logs:Record<string,unknown>[]=[];
 const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'scope'},url=>url==='pm'?pm.value:kpi.value);
 assert.equal(await check('access-missing',entry=>logs.push(entry)),false);
 assert.ok(pm.queries.some(query=>query.includes('pm_workspace_roles')));
 assert.ok(logs.some(entry=>entry.dependency==='pm'&&entry.errorCode==='MIGRATION_REQUIRED'));
});
test('missing recurring BAU tables block PM readiness independently',async()=>{
 for(const table of ['bau_schedules','bau_schedule_versions','bau_occurrences','bau_receipts']){
  const logs:Record<string,unknown>[]=[],pm=client({missing:'pm_workspace.'+table}),kpi=client();
  const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'scope'},url=>url==='pm'?pm.value:kpi.value);
  assert.equal(await check('bau-missing',entry=>logs.push(entry)),false,table);
  assert.ok(logs.some(entry=>entry.dependency==='pm'&&entry.errorCode==='MIGRATION_REQUIRED'),table);
  assert.equal(pm.closed,1);assert.equal(kpi.closed,1);
 }
});

test('missing KPI period tables and authority lookups block KPI readiness independently',async()=>{
 for(const table of ['kpi_period_cycles','kpi_period_measurements','kpi_period_publications','kpi_period_receipts','kpi_period_audit','pm_members','pm_workspace_roles','pm_team_memberships','pm_project_teams','pm_access_cutover']){
  const logs:Record<string,unknown>[]=[],pm=client(),kpi=client({missing:'pm_workspace.'+table});
  const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'scope'},url=>url==='pm'?pm.value:kpi.value);
  assert.equal(await check('kpi-period-missing',entry=>logs.push(entry)),false,table);
  assert.ok(logs.some(entry=>entry.dependency==='kpi'&&entry.errorCode==='MIGRATION_REQUIRED'),table);
  assert.equal(pm.closed,1);assert.equal(kpi.closed,1);
 }
});

test('timed-out connections are ended within shared deadline and logs are redacted',async()=>{
 const a=client({hang:true}),b=client({hang:true}),logs:unknown[]=[];
 const check=createReadiness({mode:'google',controlUrl:'a',kpiUrl:'b',workspaceScopeId:'secret-scope'},url=>url==='a'?a.value:b.value,30);
 const start=Date.now();assert.equal(await check('id',e=>logs.push(e)),false);assert.ok(Date.now()-start<500);assert.equal(a.closed,1);assert.equal(b.closed,1);assert.ok(!JSON.stringify(logs).includes('secret-scope'));
});
test('telemetry never accepts raw paths or arbitrary exception codes',()=>{
 assert.equal(requestRoute('/api/secret@example.com'),'unknown');assert.equal(requestRoute('/api/commands'),'/api/commands');assert.equal(safeErrorCode({code:'password-secret'}),'INTERNAL');assert.equal(safeErrorCode({code:'42P01'}),'42P01');
});
