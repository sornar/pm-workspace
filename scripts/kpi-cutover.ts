import {supabaseTls} from '../server/supabase-tls.ts';
/** Operator-only cutover gate. Never run this with an application database role. */
import {Client} from 'pg';
import {validateControlUrl} from '../server/supabase-control.ts';
const action=process.argv[2],url=process.env.SUPABASE_ADMIN_DB_URL,sheet=process.env.GOOGLE_SPREADSHEET_ID;
if(!['freeze','verify','rollback','open'].includes(action)||!url||!sheet)throw Error('Use freeze|verify|rollback|open with SUPABASE_ADMIN_DB_URL and GOOGLE_SPREADSHEET_ID.');
validateControlUrl(url);
const client=new Client({connectionString:url,ssl:supabaseTls(),connectionTimeoutMillis:10000,query_timeout:15000});
const tables=['kpis','teams','app_users','user_team_access'];
const adminFunctions=['admin_create_app_user','admin_update_user_access','admin_set_user_active','admin_create_team','admin_update_team','admin_revoke_user_sessions'];
try{
 await client.connect();await client.query('begin');await client.query("set local lock_timeout='5s'");
 await client.query("select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))");
 await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['pm_workspace:'+sheet]);
 const pending=await client.query('select id from pm_workspace.pending_writes where scope=$1',[sheet]);
 if(pending.rowCount)throw Error('Unresolved Sheets writes remain. Reconcile them before cutover.');
 const fingerprint=async()=>(await client.query("select count(*)::int as count,md5(string_agg((to_jsonb(k)-'pm_revision')::text,',' order by id)) as hash from public.kpis k")).rows[0];
 const snapshot=(await client.query("select body from pm_workspace.kpi_documents where kind='cutover' and id='latest'")).rows[0]?.body;
 if(action==='freeze'){
  await client.query('lock table public.kpis,public.teams,public.app_users,public.user_team_access in access exclusive mode');
  if(snapshot&&!snapshot.rolledBack&&!snapshot.openedAt)throw Error('A cutover is already frozen. Verify or roll it back first.');
  const grants=(await client.query(`select format('grant %s on table %I.%I to %s',privilege_type,table_schema,table_name,case when grantee='PUBLIC' then 'PUBLIC' else quote_ident(grantee) end) as sql from information_schema.table_privileges where table_schema='public' and table_name=any($1::text[]) and grantee in ('PUBLIC','anon','authenticated','service_role')`,[tables])).rows.map(r=>r.sql);
  const routines=(await client.query(`select p.oid::regprocedure::text as signature,coalesce(jsonb_agg(jsonb_build_object('role',case when a.grantee=0 then 'PUBLIC' else r.rolname end,'privilege',a.privilege_type)) filter(where a.grantee=0 or r.rolname in ('anon','authenticated','service_role')),'[]') as grants from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a left join pg_roles r on r.oid=a.grantee where n.nspname='public' and p.proname=any($1::text[]) group by p.oid`,[adminFunctions])).rows;
  for(const routine of routines){if(!/^(?:public\.)?[a-z_]+\([a-z0-9_, [\]]*\)$/.test(routine.signature))throw Error('Review unexpected function signature before cutover.');for(const grant of routine.grants)grants.push(`grant execute on function public.${routine.signature.replace(/^public\./,'')} to ${grant.role==='PUBLIC'?'PUBLIC':'"'+grant.role+'"'}`);}
  const before=await fingerprint();
  await client.query("insert into pm_workspace.kpi_documents(kind,id,body) values('cutover','latest',$1) on conflict(kind,id) do update set body=excluded.body",[JSON.stringify({before,grants,startedAt:new Date().toISOString()})]);
  await client.query("update pm_workspace.kpi_documents set body=jsonb_build_object('readOnly',true) where kind='system' and id='writes'");
  await client.query('revoke all on public.kpis,public.teams,public.app_users,public.user_team_access from public,anon,authenticated,service_role');
  for(const routine of routines)await client.query(`revoke all on function public.${routine.signature.replace(/^public\./,'')} from public,anon,authenticated,service_role`);
  console.log(JSON.stringify({status:'frozen',...before,deadline:new Date(Date.now()+30*60000).toISOString()}));
 }else{
  if(!snapshot)throw Error('No cutover snapshot exists.');
  const current=await fingerprint();if(JSON.stringify(current)!==JSON.stringify(snapshot.before))throw Error('Data changed after freeze. Investigate before opening or rolling back.');
  if(action==='verify')console.log(JSON.stringify({status:'verified',...current,elapsedMinutes:(Date.now()-Date.parse(snapshot.startedAt))/60000}));
  if(action==='rollback'){
   if(snapshot.openedAt)throw Error('Writes were opened. Automatic rollback is forbidden because acknowledged PM saves may exist.');
   for(const sql of snapshot.grants)await client.query(sql);snapshot.rolledBack=true;
  }
  if(action==='open'){
   if(snapshot.rolledBack||Date.now()-Date.parse(snapshot.startedAt)>30*60000)throw Error('Cutover was rolled back or exceeded 30 minutes. Rehearse again.');
   if(process.env.PILOT_ACCEPTED!=='yes'||process.env.DEPLOYED_AUTH_VERIFIED!=='yes'||process.env.LEGACY_EDGE_DISABLED!=='yes')throw Error('Pilot acceptance, deployed auth checks, and legacy Edge Function retirement must be completed first.');
   await client.query("update pm_workspace.kpi_documents set body=jsonb_build_object('readOnly',false) where kind='system' and id='writes'");snapshot.openedAt=new Date().toISOString();
  }
  if(action!=='verify')await client.query("update pm_workspace.kpi_documents set body=$1 where kind='cutover' and id='latest'",[JSON.stringify(snapshot)]);
 }
 await client.query('commit');
}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{await client.end();}
