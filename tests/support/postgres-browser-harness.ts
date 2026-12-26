import {createServer,type Server} from 'node:http';
import {mkdtemp,mkdir,readFile,symlink,writeFile,lstat,unlink,rmdir} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {resolve,join} from 'node:path';
import next from 'next';
import {Pool,type PoolClient} from 'pg';
import {postgresFixture} from './postgres-fixture.ts';
import {projectReviewFixture} from './project-review-fixture.ts';
import {PostgresStateStore,writePmState} from '../../server/postgres-state.ts';
import {PostgresKpiStore} from '../../server/kpi-store.ts';
import {KpiPeriodService} from '../../server/kpi-period-service.ts';
import {BauService} from '../../server/bau-service.ts';
import {PostgresBauStore} from '../../server/bau-postgres.ts';
import {Repository} from '../../server/store.ts';
import {createApiHandler} from '../../server/http.ts';
import {issueSession} from '../../server/auth.ts';
import {emptyFteState} from '../../src/domain/fte-model.ts';
import {fixture,member,NOW} from '../fixtures.ts';

const scope='wr1-browser',port=3105,origin='http://127.0.0.1:'+port;
const connectorEnv=/^(NEXT_PUBLIC_)?(ISSUE_STORAGE_|SUPABASE|GOOGLE_|SESSION_SECRET$|DATABASE_URL$|PM_DATABASE_URL$|CRON_SECRET$|INTEGRATION_ENCRYPTION_KEY$|WORKSPACE_SCOPE_ID$|APP_)/;
const assertEnvironmentIsolated=()=>{if(Object.keys(process.env).some(key=>connectorEnv.test(key)))throw Error('Connector/session env appeared inside the isolated test process.');};
export async function postgresBrowserHarness(options:{kpiPeriods?:boolean;kpiHistory?:boolean;allowKpiPeriodWrites?:boolean;recurringBau?:boolean;allowBauWrites?:boolean;beforeTaskRead?:(url:URL)=>Promise<void>|undefined}={}){
 // Keep production connector/session variables out of this fixture process.
 for(const key of Object.keys(process.env))if(connectorEnv.test(key))delete process.env[key];
 const f=await postgresFixture();
 const runtimePool=new Pool({connectionString:f.runtimeUrl,ssl:false,max:1,connectionTimeoutMillis:5000,query_timeout:15000,idleTimeoutMillis:1000});runtimePool.on('error',()=>{});
 const metrics={reviewPmQueries:0,reviewFteQueries:0,kpiReads:0,aggregateRequests:0,browserMutations:0};
 let server:Server|undefined,app:ReturnType<typeof next>|undefined,runtimeRoot:string|undefined,closing:Promise<void>|undefined,fteFailure=false,kpiFailure=false;
 const close=()=>closing??=(async()=>{
  const errors:unknown[]=[];
  const attempt=async(work:()=>Promise<void>)=>{try{await work();}catch(error){errors.push(error);}};
  await attempt(async()=>{if(server)await new Promise<void>(resolve=>{server!.closeAllConnections();server!.close(()=>resolve());});});
  await attempt(async()=>{await app?.close();});
  await attempt(async()=>{await runtimePool.end();});
  await attempt(async()=>{await f.close();});
  await attempt(async()=>{
   if(runtimeRoot){
    for(const name of ['.next','public','node_modules']){const link=join(runtimeRoot,name);const stat=await lstat(link).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});if(stat){if(!stat.isSymbolicLink())throw Error('Refuse to remove a non-link test runtime entry.');await unlink(link);}}
    await unlink(join(runtimeRoot,'next.config.mjs')).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await rmdir(runtimeRoot);
   }
  });
  if(errors.length)throw errors[0];
 })();
 try{
  await f.admin.query(`grant pm_workspace_writer to ${new URL(f.runtimeUrl).username}`);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic browser fixture')",[scope]);
  const state=projectReviewFixture();
  state.members.forEach(row=>{row.name=row.id==='frank'?'FTE requester [SIMULATED TEST]':row.id+' [SIMULATED TEST]';row.email=row.id+'@example.invalid';row.googleSub='synthetic-test-'+row.id;});
  state.members.push({...member('backup-admin','PM'),name:'Backup Admin [SIMULATED TEST]',email:'backup-admin@example.invalid',googleSub:'synthetic-test-backup-admin'});
  state.access!.workspaceRoles.push({id:'wr-backup-admin',memberId:'backup-admin',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
  await f.admin.query('begin');try{await writePmState(f.admin,scope,{...fixture(),members:[],tasks:[],projects:[],current:[],fte:emptyFteState()},state);await f.admin.query('commit');}catch(error){await f.admin.query('rollback');throw error;}
  await f.admin.query(`insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria,midyear_comment,yearend_comment,rating_justification)
   values(1,'Visible KPI','alice','MASTER&ORDER ALLOCATION','MASTER_ORDER_ALLOCATION','Test',10,2,'items','2026-01-01','2026-12-31','PRIVATE KPI remark','{}',1,1,'{}','PRIVATE KPI comment','',''),
   (2,'HIDDEN KPI','bob','DEMAND&SUPPLY','DEMAND_SUPPLY','Test',10,3,'items','2026-01-01','2026-12-31','PRIVATE KPI remark','{}',2,1,'{}','','','')`);
  const pool={connect:async()=>{
   const client=await runtimePool.connect();
   return {query:async(text:string,params?:unknown[])=>{
    if(text.startsWith('/* project-review:pm */'))metrics.reviewPmQueries++;
    if(text.startsWith('/* project-review:fte */')){metrics.reviewFteQueries++;if(fteFailure)return client.query('select 1/0');}
    return client.query(text,params);
   },release:()=>client.release()} as unknown as PoolClient;
  }};
  const store=Object.assign(Object.create(PostgresStateStore.prototype),{scope,pool,active:null,save:()=>{throw Error('Fixture browser writes forbidden');}}) as PostgresStateStore;
  const kpis=Object.assign(Object.create(PostgresKpiStore.prototype),{scope,pool:f.pool}) as PostgresKpiStore;
  const get=kpis.get.bind(kpis);kpis.get=async ids=>{metrics.kpiReads++;if(kpiFailure){await f.pool.query('select 1/0');}return get(ids);};
  const cfg={mode:'google' as const,origin,secret:randomBytes(48).toString('base64url'),googleClientId:'simulated-test-client',workspaceId:'isolated-wr1-browser-fixture'};
  const kpiPeriods=options.kpiPeriods?new KpiPeriodService(kpis.periodStore()):undefined;
  if(kpiPeriods){
   const at='2026-10-09T03:00:00Z';
   const seeded:[string,string,string,number,string][]=[
    ['period-open','2026-10','MASTER_ORDER_ALLOCATION',1,'alice'],
    ['period-closed','2026-09','MASTER_ORDER_ALLOCATION',1,'alice'],
    ['period-hidden','2026-10','DEMAND_SUPPLY',2,'bob'],
   ];
   if(options.allowKpiPeriodWrites)seeded.push(['period-close-ready','2026-09','MASTER_ORDER_ALLOCATION',1,'alice']);
   if(options.kpiHistory)seeded.push(['period-earlier','2026-07','MASTER_ORDER_ALLOCATION',1,'alice']);
   for(const [id,month,teamId,kpiId,editor] of seeded){
    await kpiPeriods.execute('pm',{requestId:'seed-'+id,command:{type:'CREATE_KPI_CYCLE',id,teamId,
     periodSchemeId:id==='period-close-ready'?'fixture-monthly-close-check':'fixture-monthly',month,manifest:[{kpiId,definitionVersion:1,title:kpiId===1?'Visible KPI':'HIDDEN KPI',
      unit:'items',aggregation:'SUM',direction:'HIGHER_IS_BETTER',target:'10',weightBps:10000,editorIds:[editor],
      slots:[{inputKey:'monthly',required:true,sourceContract:'PRIVATE_SOURCE_CONTRACT'}]}]}},at);
    if(id==='period-hidden')continue;
    await kpiPeriods.execute('alice',{requestId:'save-'+id,cycleId:id,command:{type:'SAVE_KPI_MEASUREMENT',version:1,kpiId:1,
     observation:{inputKey:'monthly',sourceKey:'PRIVATE_SOURCE_'+id,value:id==='period-earlier'?'10':'0'},
     evidence:{reference:'https://private.invalid/?credential=DO_NOT_RENDER',contentHash:'a'.repeat(64)},attested:true,reason:''}},at);
    if(id==='period-closed'||id==='period-earlier'||id==='period-close-ready'){
     await kpiPeriods.execute('alice',{requestId:'submit-'+id,cycleId:id,command:{type:'SUBMIT_KPI_CYCLE',version:2}},at);
     await kpiPeriods.execute('pm',{requestId:'review-'+id,cycleId:id,command:{type:'REVIEW_KPI_MEASUREMENT',version:3,kpiId:1,inputKey:'monthly',measurementRevision:1}},at);
     if(id==='period-closed'||id==='period-earlier')await kpiPeriods.execute('pm',{requestId:'close-'+id,cycleId:id,command:{type:'CLOSE_KPI_CYCLE',version:4}},at);
    }
   }
  }
  const recurringBau=options.recurringBau?new BauService(new PostgresBauStore(f.pool,scope),cfg.secret):undefined;
  if(recurringBau){
   const date=(offset:number)=>new Date(Date.now()+7*3600000+offset*86400000).toISOString().slice(0,10);
   for(const [id,teamId,ownerId,workstream,title] of [
    ['bau-visible','MASTER_ORDER_ALLOCATION','alice','MASTER_DATA','Synthetic team routine'],
    ['bau-hidden','DEMAND_SUPPLY','bob','WS_B','HIDDEN BAU routine'],
   ]){
    await recurringBau.saveSchedule('pm','seed-'+id,{id,teamId,ownerId,
     task:{title,description:'Synthetic BAU only',workstream,projectId:'',ownerId,priority:'NORMAL',estimatedHours:2,requiresReview:false},
     rule:{kind:'DAILY',anchor:date(-2),interval:1},dueRule:{kind:'CALENDAR_DAYS',offset:4}});
    await recurringBau.setStatus('pm','seed-active-'+id,id,1,'ACTIVE');
   }
  }
  const api=createApiHandler(cfg,new Repository(store),undefined,kpis,undefined,{log:()=>{}},{kpiPeriods,recurringBau});
  // Next starts from an isolated root without production .env files. Existing build/public
  // artifacts are reused via junctions. No dotenv file is copied.
  const repo=resolve('.');await mkdir(join(repo,'.data'),{recursive:true});
  runtimeRoot=await mkdtemp(join(repo,'.data','wr1-browser-runtime-'));
  await symlink(join(repo,'.next'),join(runtimeRoot,'.next'),'junction');
  await symlink(join(repo,'public'),join(runtimeRoot,'public'),'junction');
  await symlink(join(repo,'node_modules'),join(runtimeRoot,'node_modules'),'junction');
  const build=JSON.parse(await readFile(join(repo,'.next','required-server-files.json'),'utf8'));
  if(Object.keys(build.config.env??{}).some(key=>!['NEXT_PUBLIC_BUILD_SHA','NEXT_PUBLIC_RELEASED_AT'].includes(key)))throw Error('Unexpected build env key; inspect before test runtime.');
  // NextCustomServer resolves config from disk; prevent ancestor config discovery.
  await writeFile(join(runtimeRoot,'next.config.mjs'),"export default {distDir:'.next',reactStrictMode:true,poweredByHeader:false,env:{}};\n",{flag:'wx'});
  app=next({dir:runtimeRoot,dev:false,hostname:'127.0.0.1',port,conf:{...build.config,env:{},distDir:'.next'}});
  await app.prepare();assertEnvironmentIsolated();const frontend=app.getRequestHandler();
  server=createServer(async(req,res)=>{
   const url=new URL(req.url??'/',origin);
   try{
    if(url.pathname==='/__test'){
     res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html lang="en"><title>Isolated SQL review</title><h1>Isolated PostgreSQL — simulated sessions</h1><p>Synthetic fixtures only. This is not Google sign-in or production.</p>'+['pm','charlie','alice','bob'].map(id=>'<p><a href="/__test/session/'+id+'">'+id+' [SIMULATED TEST]</a></p>').join('')+'</html>');return;
    }
    if(url.pathname.startsWith('/__test/session/')){
     const id=url.pathname.slice('/__test/session/'.length);
     if(!['pm','charlie','alice','bob'].includes(id)){res.writeHead(404);res.end();return;}
     const actor=(await store.bootstrapPage(id)).actor,session=issueSession(actor,cfg.secret);
     res.setHeader('Set-Cookie','pm_session='+session.token+'; Path=/; HttpOnly; SameSite=Lax');
     res.writeHead(302,{Location:'/project-review?project=cross&weekStart=2026-09-14'});res.end();return;
    }
    if(url.pathname.startsWith('/api/')&&(req.method??'GET')!=='GET'){
     const write=Boolean(req.method==='POST'&&(
      options.kpiPeriods&&options.allowKpiPeriodWrites&&url.pathname==='/api/kpi-periods/commands'||
      options.recurringBau&&options.allowBauWrites&&url.pathname==='/api/recurring-bau/commands'));
     const readOnlyPreview=Boolean(req.method==='POST'&&(
      options.kpiPeriods&&url.pathname==='/api/kpi-periods/backfill/preview'||
      options.recurringBau&&(url.pathname==='/api/recurring-bau/definition-preview'||/^\/api\/recurring-bau\/[^/]+\/future-preview$/.test(url.pathname))));
     // POST preview only evaluates scoped source metadata. Count and permit only real business mutations.
     if(write)metrics.browserMutations++;
     if(!write&&!readOnlyPreview){
      res.writeHead(405,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{code:'TEST_READ_ONLY',message:'Synthetic browser harness permits scoped reads or expressly opted-in package writes only.'}}));return;
     }
    }
    if(url.pathname==='/api/data')metrics.aggregateRequests++;
    if(options.beforeTaskRead&&req.method==='GET'&&url.pathname==='/api/tasks')await options.beforeTaskRead(url);
    if(await api(req,res))return;await frontend(req,res);assertEnvironmentIsolated();
   }catch{if(!res.headersSent){res.writeHead(500,{'Content-Type':'text/plain'});res.end('Isolated test request failed');}else res.end();}
  });
  await new Promise<void>((resolve,reject)=>{server!.once('error',reject);server!.listen(port,'127.0.0.1',resolve);});
  return {origin,metrics,close,assertEnvironmentIsolated,sourceAvailability:(fte:boolean,kpi:boolean)=>{fteFailure=!fte;kpiFailure=!kpi;},
   teamRole:async(id:string,role:'TEAM_MEMBER'|'TEAM_PM')=>{await f.admin.query('update pm_workspace.pm_team_memberships set role=$3 where scope=$1 and member_id=$2',[scope,id,role]);},
   memberTeamActive:async(id:string,active:boolean)=>{await f.admin.query('update pm_workspace.pm_team_memberships set active=$3 where scope=$1 and member_id=$2',[scope,id,active]);},
   adminRole:async(admin:boolean)=>{await f.admin.query("update pm_workspace.pm_workspace_roles set role=$2 where scope=$1 and member_id='pm'",[scope,admin?'WORKSPACE_ADMIN':'USER']);},
   runtimeRoot};
 }catch(error){await close();throw error;}
}
