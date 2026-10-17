import {Client,Pool} from 'pg';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
export interface PostgresFixtureOptions {beforeMigration?:(name:string,client:Client)=>Promise<void>;}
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
 const close=async()=>{await Promise.all(pools.map(p=>p.end()));await setup.end();await admin.query(`drop database ${database} with (force)`);await admin.query(`drop role if exists ${login}`);await admin.end();};
 try{
  for(const role of ['anon','authenticated'])await setup.query(`do $$ begin if not exists(select 1 from pg_roles where rolname='${role}') then create role ${role} nologin; end if; end $$`);
  await setup.query(`create table public.teams(team_name text primary key,is_active boolean not null default true,sort_order integer not null default 0);
   create table public.kpis(id bigint primary key,name text not null,owner text not null,team text not null references public.teams(team_name),department text,target numeric not null,actual numeric not null,unit text not null,start_date date not null,end_date date not null,remark text,smart json not null,sort_order integer not null,rating_grade smallint not null check(rating_grade between 1 and 5),rating_criteria json not null,last_year_result numeric,rating_justification text not null default '',midyear_comment text not null default '',yearend_comment text not null default '',created_at timestamptz not null default now(),updated_at timestamptz not null default now());
   alter table public.teams enable row level security;alter table public.kpis enable row level security;`);
  const migrations=await readdir(new URL('../../supabase/migrations/',import.meta.url));
  for(const name of fixtureMigrationNames(migrations)){
   await options.beforeMigration?.(name,setup);
   let sql=await readFile(new URL('../../supabase/migrations/'+name,import.meta.url),'utf8');
   sql=sql.replace(/create role (pm_\w+) ([^;]+);/g,(_,role,options)=>`do $$ begin if not exists(select 1 from pg_roles where rolname='${role}') then create role ${role} ${options}; end if; end $$;`);
   await setup.query(sql);
  }
  await setup.query(`create role ${login} login password '${password}' nosuperuser nocreatedb nocreaterole inherit nobypassrls; grant pm_kpi_server to ${login};`);
  await setup.query(`insert into public.teams(team_id,team_name,sort_order,is_active) values('DATA_REPORT','DATA&REPORT',10,true),('DEMAND_SUPPLY','DEMAND&SUPPLY',20,true),('MASTER_ORDER_ALLOCATION','MASTER&ORDER ALLOCATION',30,true),('INACTIVE','Inactive',40,false);insert into pm_workspace.pm_workstreams(scope,position,id,"teamId",name,description,version,active) values('test-scope',0,'MASTER_DATA','MASTER_ORDER_ALLOCATION','Master Data','',1,true),('test-scope',1,'ORDERING','MASTER_ORDER_ALLOCATION','Ordering','',1,true),('test-scope',2,'ALLOCATION','MASTER_ORDER_ALLOCATION','Allocation Management','',1,true);update pm_workspace.kpi_documents set body='{"readOnly":false}' where kind='system' and id='writes';`);
  const runtime=new URL(scoped);runtime.username=login;runtime.password=password;
  const pool=new Pool({connectionString:runtime.href,ssl:false,max:2,application_name:'pm-kpi-integration'});pools.push(pool);
  return {admin:setup,pool,close,adminUrl:scoped.href,runtimeUrl:runtime.href};
 }catch(error){await close();throw error;}
}
