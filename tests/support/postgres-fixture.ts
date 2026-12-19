import {Client,Pool} from 'pg';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
export interface PostgresFixtureOptions {restrictedMigration?:string;beforeMigration?:(name:string,client:Client)=>Promise<void>;}
/** Legacy KPI prerequisites are built below; Supabase auth bootstrap is not a vanilla-PG fixture. */
export function fixtureMigrationNames(names:readonly string[]):string[]{
 return names.filter(name=>/^\d{14}_.+\.sql$/.test(name)&&name>='20260914093041_pm_workspace_control_store.sql'&&!name.includes('retire_legacy_smartkpi_write_access')).sort();
}
/** Explicit local-only admin URL; creates and removes a fresh database, never resets an existing one. */
export async function postgresFixture(options:PostgresFixtureOptions={}){
 const raw=process.env.PM_TEST_DATABASE_URL;
 if(!raw)throw new Error('PM_TEST_DATABASE_URL is required for PostgreSQL integration tests.');
 const url=new URL(raw);
 if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!/^\/pm_workspace_test[a-z0-9_]*$/.test(url.pathname)||url.search)throw new Error('Test database must be loopback pm_workspace_test*, without URL query options.');
 const suffix=randomBytes(6).toString('hex'),database='pm_workspace_test_'+suffix,login='pm_test_'+suffix,password=randomBytes(24).toString('hex');
 const admin=new Client({connectionString:raw,ssl:false});await admin.connect();
 await admin.query("select pg_advisory_lock(hashtextextended('pm_workspace_test_fixture',0))");
 await admin.query(`create database ${database}`);
 const scoped=new URL(raw);scoped.pathname='/'+database;
 const setup=new Client({connectionString:scoped.href,ssl:false});await setup.connect();
 const pools:Pool[]=[];
 const close=async()=>{
  try {
   await Promise.all(pools.map(pool=>pool.end()));
   await setup.end();
   // Pool shutdown can finish before PostgreSQL observes the final socket closing.
   await admin.query(`alter database ${database} allow_connections false`);
   const deadline=Date.now()+5000;
   for(;;){
    const {rows:[row]}=await admin.query(
     'select exists(select 1 from pg_stat_activity where datname=$1) as active',[database]);
    if(!row.active)break;
    if(Date.now()>=deadline)throw new Error('PostgreSQL test fixture connections did not drain.');
    await delay(25);
   }
   await admin.query(`drop database ${database}`);
   await admin.query(`drop role if exists ${login}`);
   if(options.restrictedMigration)await admin.query(`drop role if exists pm_migrator_${suffix}`);
  } finally {
   await admin.end();
  }
 };
 try{
  for(const role of ['anon','authenticated','service_role'])await setup.query(`do $$ begin if not exists(select 1 from pg_roles where rolname='${role}') then create role ${role} nologin; end if; end $$`);
  // Match the native display-name FKs and managed timestamps from the pinned legacy Team migration.
  // Only the referenced auth user identity is needed from the provider's auth schema.
  await setup.query(`
   create schema auth;
   create table auth.users(id uuid primary key);
   create table public.teams (
    team_name text primary key, is_active boolean not null default true, sort_order integer not null default 0,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    constraint teams_name_not_blank check (btrim(team_name) <> '')
   );
   create table public.app_users (
    user_id uuid primary key references auth.users(id) on delete cascade, username text not null,
    authority text not null default 'editor', is_active boolean not null default true,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    constraint app_users_username_format check (username = lower(btrim(username)) and username ~ '^[a-z0-9._-]{3,64}$'),
    constraint app_users_authority check (authority in ('admin', 'editor', 'viewer'))
   );
   create unique index app_users_username_lower_uidx on public.app_users(lower(username));
   create table public.user_team_access (
    user_id uuid not null references public.app_users(user_id) on delete cascade,
    team_name text not null references public.teams(team_name) on update cascade on delete restrict,
    created_at timestamptz not null default now(),
    primary key (user_id, team_name)
   );
   create index user_team_access_team_idx on public.user_team_access(team_name);
   create table public.kpis(
    id bigint primary key, name text not null, owner text not null,
    team text not null references public.teams(team_name) on update cascade on delete restrict,
    department text, target numeric not null, actual numeric not null, unit text not null,
    start_date date not null, end_date date not null, remark text, smart json not null, sort_order integer not null,
    rating_grade smallint not null check(rating_grade between 1 and 5), rating_criteria json not null, last_year_result numeric,
    rating_justification text not null default '', midyear_comment text not null default '', yearend_comment text not null default '',
    created_at timestamptz not null default now(), updated_at timestamptz not null default now()
   );
   create index kpis_team_idx on public.kpis(team);
   alter table public.teams enable row level security;
   alter table public.app_users enable row level security;
   alter table public.user_team_access enable row level security;
   alter table public.kpis enable row level security;
   create schema private;
   revoke all on schema private from public, anon, authenticated, service_role;
   create function private.set_managed_updated_at() returns trigger
   language plpgsql security invoker set search_path = '' as $$
   begin new.updated_at := now(); return new; end
   $$;
   revoke all on function private.set_managed_updated_at() from public, anon, authenticated, service_role;
   create trigger teams_set_updated_at before update on public.teams
    for each row execute function private.set_managed_updated_at();
   create trigger app_users_set_updated_at before update on public.app_users
    for each row execute function private.set_managed_updated_at();
  `);
  const legacyTimestamps=new URL('../../supabase/migrations/20260711065541_security_and_audit_hardening.sql',import.meta.url);
  await setup.query(await readFile(legacyTimestamps,'utf8'));
  const migrations=await readdir(new URL('../../supabase/migrations/',import.meta.url));
  for(const name of fixtureMigrationNames(migrations)){
   await options.beforeMigration?.(name,setup);
   let sql=await readFile(new URL('../../supabase/migrations/'+name,import.meta.url),'utf8');
   sql=sql.replace(/create role (pm_\w+) ([^;]+);/g,(_,role,options)=>`do $$ begin if not exists(select 1 from pg_roles where rolname='${role}') then create role ${role} ${options}; end if; end $$;`);
   if(name===options.restrictedMigration){
    // Reproduce the managed executor without superuser, bypassrls or inherited host ownership.
    const role='pm_migrator_'+suffix;
    await setup.query(`create role ${role} nologin nosuperuser noinherit nobypassrls;
      grant create,usage on schema pm_workspace to ${role};
      grant pm_cutover_owner to ${role} with inherit false, set true;
      set session authorization ${role}`);
    await setup.query(sql);
    await setup.query('reset session authorization');
   }else await setup.query(sql);
  }
  await setup.query(`create role ${login} login password '${password}' nosuperuser nocreatedb nocreaterole inherit nobypassrls; grant pm_kpi_server to ${login};`);
  await setup.query(`insert into public.teams(team_id,team_name,sort_order,is_active) values('DATA_REPORT','DATA&REPORT',10,true),('DEMAND_SUPPLY','DEMAND&SUPPLY',20,true),('MASTER_ORDER_ALLOCATION','MASTER&ORDER ALLOCATION',30,true),('INACTIVE','Inactive',40,false);insert into pm_workspace.pm_workstreams(scope,position,id,"teamId",name,description,version,active) values('test-scope',0,'MASTER_DATA','MASTER_ORDER_ALLOCATION','Master Data','',1,true),('test-scope',1,'ORDERING','MASTER_ORDER_ALLOCATION','Ordering','',1,true),('test-scope',2,'ALLOCATION','MASTER_ORDER_ALLOCATION','Allocation Management','',1,true);update pm_workspace.kpi_documents set body='{"readOnly":false}' where kind='system' and id='writes';`);
  const runtime=new URL(scoped);runtime.username=login;runtime.password=password;
  const pool=new Pool({connectionString:runtime.href,ssl:false,max:2,application_name:'pm-kpi-integration'});pools.push(pool);
  return {admin:setup,pool,close,adminUrl:scoped.href,runtimeUrl:runtime.href};
 }catch(error){await close();throw error;}
}
