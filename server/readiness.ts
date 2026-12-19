import {Socket} from 'node:net';
import {Client} from 'pg';
import {supabaseTls} from './supabase-tls.ts';
import {PM_TABLES} from './pm-tables.ts';
import {FTE_TABLE_NAMES} from './fte-tables.ts';
import {AUTOMATION_TABLE_NAMES} from './automation-tables.ts';
import {ACCESS_TABLE_NAMES} from './access-tables.ts';
import {PROVISIONING_TABLE_NAMES} from './provisioning-store.ts';
import {safeErrorCode,type LogSink} from './observability.ts';
export type ReadinessCheck=(requestId:string,log:LogSink)=>Promise<boolean>;
export interface ProbeClient {connect():Promise<unknown>;query(sql:string,values?:unknown[]):Promise<{rows:Record<string,unknown>[]}>;end():Promise<unknown>;}
type Settings={mode:'demo'|'google';controlUrl?:string;kpiUrl?:string;workspaceScopeId:string};
const productionClient=(url:string):ProbeClient=>{const socket=new Socket();const client=new Client({stream:()=>socket,connectionString:url,ssl:supabaseTls(),connectionTimeoutMillis:4000,statement_timeout:3500,query_timeout:4000,application_name:'pm-readiness'});client.on('error',()=>{});return {connect:()=>client.connect(),query:(sql,values)=>client.query(sql,values),end:async()=>{socket.destroy();await client.end();}};};
// Check the same static projections and SELECT grants in a single round trip.
// Each arm returns zero rows. UNION ALL only needs a common output type.
function schemaProbe(checks:string[]):string {
 return checks.map(sql=>`select 1 from (${sql}) as probe`).join(' union all ');
}
/** Fresh, disposable connections prevent a blocked probe from starving application pools. */
export function createReadiness(cfg:Settings,factory:(url:string)=>ProbeClient=productionClient,budgetMs=4500):ReadinessCheck {
 return async(requestId,log)=>{
  if(cfg.mode==='demo')return true;
  return (await Promise.all((['pm','kpi'] as const).map(async dependency=>{
   const start=performance.now();let client:ProbeClient|undefined,timer:ReturnType<typeof setTimeout>|undefined,errorCode='INTERNAL';
   try{
    const url=dependency==='pm'?cfg.controlUrl:cfg.kpiUrl;if(!url)throw Error('configuration');client=factory(url);
    const probe=async()=>{
     await client!.connect();
     const checks:string[]=[];
     if(dependency==='pm'){
      const marker=await client!.query('select 1 as ready from pm_workspace.pm_storage where scope=$1',[cfg.workspaceScopeId]);
      if(!marker.rows.length){errorCode='MIGRATION_REQUIRED';throw Error('marker');}
      for(const definition of PM_TABLES)checks.push(`select scope,position,${Object.keys(definition.fields).map(f=>'"'+f+'"').join(',')} from pm_workspace.pm_${definition.table} limit 0`);
      for(const table of FTE_TABLE_NAMES)checks.push(`select * from pm_workspace.${table} limit 0`);
      for(const table of AUTOMATION_TABLE_NAMES)checks.push(`select * from pm_workspace.${table} limit 0`);
      checks.push('select scope,id,team_id from pm_workspace.pm_automation_rules limit 0');
      for(const table of ACCESS_TABLE_NAMES)checks.push(`select * from pm_workspace.${table} limit 0`);
      for(const table of PROVISIONING_TABLE_NAMES)checks.push(`select * from pm_workspace.${table} limit 0`);
      for(const table of ['activity_events','pm_event_requests','request_receipts','login_buckets'])checks.push(`select * from pm_workspace.${table} limit 0`);
      for(const table of ['bau_schedules','bau_schedule_versions','bau_occurrences','bau_receipts'])checks.push(`select * from pm_workspace.${table} limit 0`);
      await client!.query(schemaProbe(checks));
     }else{
      checks.push('select team_id,team_name,sort_order,is_active from public.teams limit 0');
      checks.push('select team_id,workstream_scope,workstream_id from public.kpis limit 0');
      checks.push('select scope,id,"teamId",name,active from pm_workspace.pm_workstreams limit 0');
      for(const table of ['pm_workspace.kpi_receipts','pm_workspace.kpi_audit'])checks.push(`select * from ${table} limit 0`);
      for(const table of ['kpi_period_cycles','kpi_period_measurements','kpi_period_publications','kpi_period_receipts','kpi_period_audit','pm_members','pm_workspace_roles','pm_team_memberships','pm_project_teams','pm_access_cutover'])checks.push(`select * from pm_workspace.${table} limit 0`);
      await client!.query(schemaProbe(checks));
      const trigger=await client!.query("select 1 as ready from pg_trigger where tgrelid='public.kpis'::regclass and tgname='pm_kpi_active_team' and tgenabled in ('O','A')");
      if(!trigger.rows.length){errorCode='MIGRATION_REQUIRED';throw Error('trigger');}
     }
     const gate=await client!.query("select body from pm_workspace.kpi_documents where kind='system' and id='writes'");
     const body=gate.rows[0]?.body;
     if(typeof body!=='object'||body===null||!('readOnly' in body)||typeof body.readOnly!=='boolean'){errorCode='WRITE_GATE_REQUIRED';throw Error('gate');}
    };
    await Promise.race([probe(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{errorCode='PROBE_TIMEOUT';reject(Error('timeout'));},Math.min(4500,budgetMs));})]);
    log({event:'dependency',requestId,dependency,ok:true,durationMs:Math.round(performance.now()-start)});return true;
   }catch(error){const safe=errorCode==='INTERNAL'?safeErrorCode(error):errorCode;const classified=['42P01','42703'].includes(safe)?'MIGRATION_REQUIRED':safe;log({event:'dependency',requestId,dependency,ok:false,errorCode:classified,durationMs:Math.round(performance.now()-start)});return false;}
   finally{if(timer)clearTimeout(timer);if(client)void client.end().catch(()=>{});}
  }))).every(Boolean);
 };
}
