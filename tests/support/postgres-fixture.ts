import {Client,Pool} from 'pg';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';

export interface PostgresFixtureOptions {
 beforeMigration?:(name:string,client:Client)=>Promise<void>;
 timeoutMs?:number;
}

/** Legacy KPI prerequisites are built below; Supabase auth bootstrap is not a vanilla-PG fixture. */
export function fixtureMigrationNames(names:readonly string[]):string[]{
 return names.filter(name=>/^\d{14}_.+\.sql$/.test(name)&&name>='20260914093041_pm_workspace_control_store.sql'&&!name.includes('retire_legacy_smartkpi_write_access')).sort();
}

class CreationError extends AggregateError {}

/**
 * Use only in a dedicated disposable cluster owned by the test runner. Loopback
 * does not establish isolation: bootstrap and migration roles are cluster-wide,
 * shared and intentionally not dropped. Returned URLs contain test credentials;
 * do not log them, the fixture, its pool, or role-creation SQL.
 */
export async function postgresFixture(options:PostgresFixtureOptions={}){
 const requestedTimeout=options.timeoutMs??30000;
 if(typeof requestedTimeout!=='number'||!Number.isFinite(requestedTimeout)||requestedTimeout<=0||requestedTimeout>2147483647)throw new RangeError('timeoutMs must be a finite positive number no greater than 2147483647.');
 const timeoutMs=Math.ceil(requestedTimeout);
 const raw=process.env.PM_TEST_DATABASE_URL;
 if(!raw)throw new Error('PM_TEST_DATABASE_URL is required for PostgreSQL integration tests.');
 let url:URL;
 try{url=new URL(raw);}catch{throw new Error('Invalid test database URL.');}
 if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!/^\/pm_workspace_test[a-z0-9_]*$/.test(url.pathname)||url.search)throw new Error('Test database must be loopback pm_workspace_test*, without URL query options.');
 const suffix=randomBytes(6).toString('hex'),database='pm_workspace_test_'+suffix,login='pm_test_'+suffix,password=randomBytes(24).toString('hex');
 const clientConfig={ssl:false,connectionTimeoutMillis:timeoutMs,query_timeout:timeoutMs};
 const admin=new Client({connectionString:raw,...clientConfig});
 let adminAttempted=false,setup:Client|undefined,setupAttempted=false,databaseOwned=false,loginOwned=false,adminUnusable=false;
 const pools:Pool[]=[];
 const unexpectedErrors:unknown[]=[];
 const watch=(client:Client)=>client.on('error',error=>{unexpectedErrors.push(error);});
 watch(admin);

 // Every action has rejection handlers even after the deadline has elapsed.
 const bounded=<T>(label:string,action:()=>Promise<T>,onTimeout?:()=>unknown[]):Promise<T>=>new Promise((resolve,reject)=>{
  let settled=false;
  const timer=setTimeout(()=>{
   if(settled)return;
   settled=true;
   const extra=onTimeout?.()??[];
   reject(new AggregateError(extra,`${label} timed out after ${timeoutMs}ms; outcome is unknown.${onTimeout?' Connection termination is not confirmed.':''}`));
  },timeoutMs);
  Promise.resolve().then(action).then(value=>{
   if(settled)return;
   settled=true;clearTimeout(timer);resolve(value);
  },error=>{
   if(settled)return;
   settled=true;clearTimeout(timer);reject(error);
  });
 });
 const destroy=(client:Client):unknown[]=>{
  if(client===admin)adminUnusable=true;
  try{
   const connection=(client as unknown as {connection:{stream:{destroy:()=>unknown}}}).connection;
   connection.stream.destroy();
   return [];
  }catch(error){return [error];}
 };
 const owned=<T>(label:string,client:Client,action:()=>Promise<T>):Promise<T>=>
  bounded(label,action,()=>destroy(client)).catch(error=>{
   // pg's own deadlines can settle before the outer deadline. A query read
   // timeout does not prove the server stopped executing the query.
   if(error instanceof Error&&/^(Query read timeout|timeout expired|Connection terminated due to connection timeout)$/.test(error.message)){
    const failures=destroy(client);
    throw new AggregateError([error,...failures],`${label} timed out; outcome is unknown. Connection termination is not confirmed.`);
   }
   throw error;
  });
 let closePromise:Promise<void>|undefined;
 // Failed and uncertain cleanup is deliberately not retried by later calls.
 const close=()=>closePromise??=(async()=>{
  const errors:unknown[]=[];
  let databaseUnresolved=false,loginUnresolved=false;
  const attempt=async(action:()=>Promise<unknown>)=>{
   try{await action();return true;}catch(error){errors.push(error);return false;}
  };
  for(const pool of pools)await attempt(()=>bounded('Pool close',()=>pool.end()));
  if(setupAttempted&&setup)await attempt(()=>owned('Setup close',setup!,()=>setup!.end()));
  if(databaseOwned){
   if(adminUnusable){
    databaseUnresolved=true;
    errors.push(new Error('Database drop was not attempted because the admin connection is unusable.'));
   }else if(await attempt(()=>owned('Database drop',admin,()=>admin.query(`drop database ${database}`)))){
    databaseOwned=false;
   }else databaseUnresolved=true;
  }
  if(loginOwned){
   if(databaseUnresolved||adminUnusable){
    loginUnresolved=true;
    errors.push(new Error('Login drop was not attempted because database cleanup or the admin connection is unresolved.'));
   }else if(await attempt(()=>owned('Login drop',admin,()=>admin.query(`drop role if exists ${login}`)))){
    loginOwned=false;
   }else loginUnresolved=true;
  }
  if(adminAttempted)await attempt(()=>owned('Admin close',admin,()=>admin.end()));
  errors.push(...unexpectedErrors);
  if(errors.length){
   const unresolved=[databaseUnresolved?`database ${database}`:'',loginUnresolved?`login ${login}`:''].filter(Boolean);
   throw new AggregateError(errors,`PostgreSQL fixture cleanup failed or timed out; cleanup may be incomplete.${unresolved.length?' Unresolved: '+unresolved.join(', ')+'.':''}`);
  }
 })();
 const creationFailure=(kind:string,name:string,duplicateCode:string,error:unknown)=>{
  const duplicate=typeof error==='object'&&error!==null&&'code' in error&&(error as {code?:unknown}).code===duplicateCode;
  return new CreationError([error],duplicate
   ? `${kind} ${name} already exists; creation was not acknowledged and it will not be dropped.`
   : `${kind} ${name} creation was not acknowledged; its outcome is unknown and it will not be dropped. Reconcile this name in the disposable cluster.`);
 };
 try{
  adminAttempted=true;
  await owned('Admin connect',admin,()=>admin.connect());
  await owned('Advisory lock',admin,()=>admin.query("select pg_advisory_lock(hashtextextended('pm_workspace_test_fixture',0))"));
  try{await owned('Database creation',admin,()=>admin.query(`create database ${database}`));databaseOwned=true;}
  catch(error){throw creationFailure('Database',database,'42P04',error);}
  const scoped=new URL(raw);scoped.pathname='/'+database;
  const setupClient=new Client({connectionString:scoped.href,...clientConfig});
  setup=setupClient;watch(setupClient);
  setupAttempted=true;
  await owned('Setup connect',setupClient,()=>setupClient.connect());
  for(const role of ['anon','authenticated'])await owned('Bootstrap role creation',setupClient,()=>setupClient.query(`do $$ begin if not exists(select 1 from pg_roles where rolname='${role}') then create role ${role} nologin; end if; end $$`));
  await owned('Legacy table setup',setupClient,()=>setupClient.query(`create table public.teams(team_name text primary key,is_active boolean not null default true,sort_order integer not null default 0);
   create table public.kpis(id bigint primary key,name text not null,owner text not null,team text not null references public.teams(team_name),department text,target numeric not null,actual numeric not null,unit text not null,start_date date not null,end_date date not null,remark text,smart json not null,sort_order integer not null,rating_grade smallint not null check(rating_grade between 1 and 5),rating_criteria json not null,last_year_result numeric,rating_justification text not null default '',midyear_comment text not null default '',yearend_comment text not null default '',created_at timestamptz not null default now(),updated_at timestamptz not null default now());
   alter table public.teams enable row level security;alter table public.kpis enable row level security;`));
  const migrations=await bounded('Migration directory read',()=>readdir(new URL('../../supabase/migrations/',import.meta.url)));
  for(const name of fixtureMigrationNames(migrations)){
   if(options.beforeMigration)await owned('Migration callback',setupClient,()=>options.beforeMigration!(name,setupClient));
   let sql=await bounded('Migration file read',()=>readFile(new URL('../../supabase/migrations/'+name,import.meta.url),'utf8'));
   sql=sql.replace(/create role (pm_\w+) ([^;]+);/g,(_,role,roleOptions)=>`do $$ begin if not exists(select 1 from pg_roles where rolname='${role}') then create role ${role} ${roleOptions}; end if; end $$;`);
   await owned('Migration execution',setupClient,()=>setupClient.query(sql));
  }
  try{await owned('Login creation',setupClient,()=>setupClient.query(`create role ${login} login password '${password}' nosuperuser nocreatedb nocreaterole inherit nobypassrls;`));loginOwned=true;}
  catch(error){throw creationFailure('Login',login,'42710',error);}
  await owned('Login grant',setupClient,()=>setupClient.query(`grant pm_kpi_server to ${login};`));
  await owned('Fixture data setup',setupClient,()=>setupClient.query(`insert into public.teams(team_id,team_name,sort_order,is_active) values('DATA_REPORT','DATA&REPORT',10,true),('DEMAND_SUPPLY','DEMAND&SUPPLY',20,true),('MASTER_ORDER_ALLOCATION','MASTER&ORDER ALLOCATION',30,true),('INACTIVE','Inactive',40,false);insert into pm_workspace.pm_workstreams(scope,position,id,"teamId",name,description,version,active) values('test-scope',0,'MASTER_DATA','MASTER_ORDER_ALLOCATION','Master Data','',1,true),('test-scope',1,'ORDERING','MASTER_ORDER_ALLOCATION','Ordering','',1,true),('test-scope',2,'ALLOCATION','MASTER_ORDER_ALLOCATION','Allocation Management','',1,true);update pm_workspace.kpi_documents set body='{"readOnly":false}' where kind='system' and id in ('writes','kpi-writes');`));
  const runtime=new URL(scoped);runtime.username=login;runtime.password=password;
  const pool=new Pool({connectionString:runtime.href,ssl:false,max:2,application_name:'pm-kpi-integration'});
  pool.on('error',error=>{unexpectedErrors.push(error);});
  pools.push(pool);
  return {admin:setupClient,pool,close,adminUrl:scoped.href,runtimeUrl:runtime.href};
 }catch(error){
  try{await close();}catch(cleanupError){
   const detail=error instanceof CreationError?` ${error.message}`:'';
   const cleanupDetail=cleanupError instanceof Error?` ${cleanupError.message}`:'';
   throw new AggregateError([error,cleanupError],`PostgreSQL fixture setup failed or timed out and cleanup failed.${detail}${cleanupDetail}`,{cause:cleanupError});
  }
  throw error;
 }
}
