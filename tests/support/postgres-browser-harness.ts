import {createServer} from 'node:http';
import {cp,mkdtemp,mkdir,readFile,symlink,writeFile,lstat,unlink,rmdir} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {resolve,join} from 'node:path';
import next from 'next';
import {Pool} from 'pg';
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
import {applyCommand} from '../../src/domain/engine.ts';
import type {Envelope} from '../../src/domain/model.ts';
import {fixture,member,NOW} from '../fixtures.ts';
import {verifyPrebuiltBrowserRoot} from './prebuilt-browser-integrity.ts';

const scope='wr1-browser';
const connectorEnv=/^(NEXT_PUBLIC_)?(SUPABASE|GOOGLE_|SESSION_SECRET$|DATABASE_URL$|PM_DATABASE_URL$|CRON_SECRET$|INTEGRATION_ENCRYPTION_KEY$|WORKSPACE_SCOPE_ID$|APP_)/;
const assertEnvironmentIsolated=()=>{if(Object.keys(process.env).some(key=>connectorEnv.test(key)))throw Error('Connector/session env appeared inside the isolated test process.');};
export async function postgresBrowserHarness(options:{kpiPeriods?:boolean;allowKpiPeriodWrites?:boolean;recurringBau?:boolean;allowBauWrites?:boolean;allowTaskWrites?:boolean;syntheticReplanReceipt?:boolean;currentSource?:boolean;prebuiltRoot?:string;port?:number}={}){
 if(options.currentSource&&options.prebuiltRoot)throw Error('Choose a source snapshot or a verified build.');
 // Keep production connector/session variables out of this fixture process.
 for(const key of Object.keys(process.env))if(connectorEnv.test(key))delete process.env[key];
 const f=await postgresFixture();
 const server=createServer();
 const originalExecArgv=[...process.execArgv];
 const runtimePool=new Pool({connectionString:f.runtimeUrl,ssl:false,max:1,connectionTimeoutMillis:5000,query_timeout:15000,idleTimeoutMillis:1000});runtimePool.on('error',()=>{});
 const metrics={reviewPmQueries:0,reviewFteQueries:0,kpiReads:0,aggregateRequests:0,browserMutations:0,replanReceiptReads:0};
 let app:ReturnType<typeof next>|undefined,runtimeRoot:string|undefined,closing:Promise<void>|undefined,fteFailure=false,kpiFailure=false;
 const close=()=>closing??=(async()=>{
  const errors:unknown[]=[];
  const trace=(step:string,state:string)=>{if(options.syntheticReplanReceipt)console.log(JSON.stringify({phase:'synthetic-fixture-cleanup',step,state}));};
  const attempt=async(step:string,work:()=>Promise<void>)=>{trace(step,'start');try{await work();trace(step,'done');}catch(error){trace(step,'failed');errors.push(error);}};
  await attempt('server',async()=>{
   if(!server.listening)return;
   await new Promise<void>((resolve,reject)=>{
    server.close(error=>error?reject(error):resolve());
    server.closeAllConnections();
   });
  });
  await attempt('next',async()=>{await app?.close();});
  process.execArgv.splice(0,process.execArgv.length,...originalExecArgv);
  await attempt('runtime-pool',async()=>{await runtimePool.end();});
  await attempt('postgres-fixture',async()=>{await f.close();});
  await attempt('runtime-root',async()=>{
   if(runtimeRoot&&!options.currentSource&&!options.prebuiltRoot){
    for(const name of ['.next','public','node_modules']){const link=join(runtimeRoot,name);const stat=await lstat(link).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});if(stat){if(!stat.isSymbolicLink())throw Error('Refuse to remove a non-link test runtime entry.');await unlink(link);}}
    for(const name of ['next.config.mjs'])
     await unlink(join(runtimeRoot,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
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
   // Forward the complete client interface: transaction cleanup also uses the
   // error listener and passes a failure to release when a client must be discarded.
   return new Proxy(client,{get(target,property){
    if(property==='query')return async(text:string,params?:unknown[])=>{
     if(text.startsWith('/* project-review:pm */'))metrics.reviewPmQueries++;
     if(text.startsWith('/* project-review:fte */')){metrics.reviewFteQueries++;if(fteFailure)return target.query('select 1/0');}
     return target.query(text,params);
    };
    const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;
   }});
  }};
  const store=Object.assign(Object.create(PostgresStateStore.prototype),{scope,pool,active:null},
   options.allowTaskWrites||options.syntheticReplanReceipt?{}:{save:()=>{throw Error('Fixture browser writes forbidden');}}) as PostgresStateStore;
  const kpis=Object.assign(Object.create(PostgresKpiStore.prototype),{scope,pool:f.pool}) as PostgresKpiStore;
  const get=kpis.get.bind(kpis);kpis.get=async ids=>{metrics.kpiReads++;if(kpiFailure){await f.pool.query('select 1/0');}return get(ids);};
  // Keep the assigned socket through startup so the port cannot be taken between discovery and listen.
  await new Promise<void>((resolve,reject)=>{
   server.once('error',reject);
   server.listen(options.port??0,'127.0.0.1',()=>{server.off('error',reject);resolve();});
  });
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Synthetic browser fixture did not bind a TCP port.');
  const port=address.port,origin='http://127.0.0.1:'+port;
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
   for(const [id,month,teamId,kpiId,editor] of seeded){
    await kpiPeriods.execute('pm',{requestId:'seed-'+id,command:{type:'CREATE_KPI_CYCLE',id,teamId,
     periodSchemeId:id==='period-close-ready'?'fixture-monthly-close-check':'fixture-monthly',month,manifest:[{kpiId,definitionVersion:1,title:kpiId===1?'Visible KPI':'HIDDEN KPI',
      unit:'items',aggregation:'SUM',direction:'HIGHER_IS_BETTER',target:'10',weightBps:10000,editorIds:[editor],
      slots:[{inputKey:'monthly',required:true,sourceContract:'PRIVATE_SOURCE_CONTRACT'}]}]}},at);
    if(id==='period-hidden')continue;
    await kpiPeriods.execute('alice',{requestId:'save-'+id,cycleId:id,command:{type:'SAVE_KPI_MEASUREMENT',version:1,kpiId:1,
     observation:{inputKey:'monthly',sourceKey:'PRIVATE_SOURCE_'+id,value:'0'},
     evidence:{reference:'https://private.invalid/?credential=DO_NOT_RENDER',contentHash:'a'.repeat(64)},attested:true,reason:''}},at);
    if(id==='period-closed'||id==='period-close-ready'){
     await kpiPeriods.execute('alice',{requestId:'submit-'+id,cycleId:id,command:{type:'SUBMIT_KPI_CYCLE',version:2}},at);
     await kpiPeriods.execute('pm',{requestId:'review-'+id,cycleId:id,command:{type:'REVIEW_KPI_MEASUREMENT',version:3,kpiId:1,inputKey:'monthly',measurementRevision:1}},at);
     if(id==='period-closed')await kpiPeriods.execute('pm',{requestId:'close-'+id,cycleId:id,command:{type:'CLOSE_KPI_CYCLE',version:4}},at);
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
  const repository=new Repository(store);
  const api=createApiHandler(cfg,repository,undefined,kpis,undefined,{log:()=>{}},{kpiPeriods,recurringBau});
  // Next starts from an isolated root without production .env files. Existing build/public
  // artifacts are reused via junctions. No dotenv file is copied.
  const repo=resolve('.');await mkdir(join(repo,'.data'),{recursive:true});
  if(options.prebuiltRoot){
   const verified=await verifyPrebuiltBrowserRoot(options.prebuiltRoot);runtimeRoot=verified.root;
   const build=JSON.parse(await readFile(join(runtimeRoot,'.next','required-server-files.json'),'utf8'));
   if(Object.keys(build.config.env??{}).some(key=>!['NEXT_PUBLIC_BUILD_SHA','NEXT_PUBLIC_RELEASED_AT'].includes(key)))throw Error('Unexpected build env key; inspect before test runtime.');
   console.log(JSON.stringify({phase:'prebuilt-fixture',...verified,syntheticOnly:true}));
   app=next({dir:runtimeRoot,dev:false,hostname:'127.0.0.1',port});
  }else{
   runtimeRoot=await mkdtemp(join(repo,'.data','wr1-browser-runtime-'));
   if(options.currentSource){
    // A real source snapshot lets Next discover app routes; it is never linked
    // back into the live source tree. Keep it for guarded cleanup after shutdown.
    await writeFile(join(runtimeRoot,'OWNER.txt'),'synthetic-bound-browser-runtime-20261114',{flag:'wx'});
    await cp(join(repo,'src'),join(runtimeRoot,'src'),{recursive:true,errorOnExist:true,force:false});
    await writeFile(join(runtimeRoot,'package.json'),await readFile(join(repo,'package.json')),{flag:'wx'});
    await writeFile(join(runtimeRoot,'tsconfig.json'),await readFile(join(repo,'tsconfig.json')),{flag:'wx'});
    await writeFile(join(runtimeRoot,'postcss.config.mjs'),await readFile(join(repo,'postcss.config.mjs')),{flag:'wx'});
    console.log(JSON.stringify({phase:'source-fixture',runtimeRoot,syntheticOnly:true}));
   }else await symlink(join(repo,'.next'),join(runtimeRoot,'.next'),'junction');
   await symlink(join(repo,'public'),join(runtimeRoot,'public'),'junction');
   await symlink(join(repo,'node_modules'),join(runtimeRoot,'node_modules'),'junction');
   const build=options.currentSource?{config:{}}:JSON.parse(await readFile(join(repo,'.next','required-server-files.json'),'utf8'));
   if(Object.keys(build.config.env??{}).some(key=>!['NEXT_PUBLIC_BUILD_SHA','NEXT_PUBLIC_RELEASED_AT'].includes(key)))throw Error('Unexpected build env key; inspect before test runtime.');
   // NextCustomServer resolves config from disk; prevent ancestor config discovery.
   await writeFile(join(runtimeRoot,'next.config.mjs'),"export default {distDir:'.next',reactStrictMode:true,poweredByHeader:false,env:{}};\n",{flag:'wx'});
   // Next forks workers using process.execArgv. Node's in-process test runner
   // exposes --test there, which would make each worker run as a test instead.
   if(options.currentSource)process.execArgv.splice(0,process.execArgv.length,...originalExecArgv.filter(arg=>!/^--test(?:[=-]|$)/.test(arg)));
   app=next({dir:runtimeRoot,dev:Boolean(options.currentSource),webpack:Boolean(options.currentSource),hostname:'127.0.0.1',port,conf:{...build.config,env:{},distDir:'.next'}});
  }
  await app.prepare();assertEnvironmentIsolated();const frontend=app.getRequestHandler();
  server.on('request',async(req,res)=>{
   const url=new URL(req.url??'/',origin);
   try{
    if(url.pathname==='/__test'){
     res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html lang="en"><title>Isolated SQL review</title><h1>Isolated PostgreSQL — simulated sessions</h1><p>Synthetic fixtures only. This is not Google sign-in or production.</p>'+['pm','charlie','alice','frank','bob'].map(id=>'<p><a href="/__test/session/'+id+'">'+id+' [SIMULATED TEST]</a></p>').join('')+'</html>');return;
    }
    if(url.pathname.startsWith('/__test/session/')){
     const id=url.pathname.slice('/__test/session/'.length);
     if(!['pm','charlie','alice','frank','bob'].includes(id)){res.writeHead(404);res.end();return;}
     const actor=(await store.bootstrapPage(id)).actor,session=issueSession(actor,cfg.secret);
     res.setHeader('Set-Cookie','pm_session='+session.token+'; Path=/; HttpOnly; SameSite=Lax');
     if(url.searchParams.get('bare')==='1'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end('<!doctype html><title>Simulated session ready</title>');return;}
     res.writeHead(302,{Location:'/project-review?project=cross&weekStart=2026-09-14'});res.end();return;
    }
    if(url.pathname.startsWith('/api/')&&(req.method??'GET')!=='GET'){
     const write=Boolean(req.method==='POST'&&(
      options.allowTaskWrites&&url.pathname==='/api/commands'||
      options.kpiPeriods&&options.allowKpiPeriodWrites&&url.pathname==='/api/kpi-periods/commands'||
      options.recurringBau&&options.allowBauWrites&&url.pathname==='/api/recurring-bau/commands'));
     const readOnlyPreview=Boolean(req.method==='POST'&&(
      options.syntheticReplanReceipt&&url.pathname==='/api/replan/receipt'||
      options.kpiPeriods&&['/api/kpi-periods/backfill/preview','/api/kpi-periods/outcome/check'].includes(url.pathname)||
      options.recurringBau&&(url.pathname==='/api/recurring-bau/definition-preview'||url.pathname==='/api/recurring-bau/outcome/check'||/^\/api\/recurring-bau\/[^/]+\/future-preview$/.test(url.pathname))));
     // POST preview only evaluates scoped source metadata. Count and permit only real business mutations.
     if(write)metrics.browserMutations++;
     if(readOnlyPreview&&url.pathname==='/api/replan/receipt')metrics.replanReceiptReads++;
     if(!write&&!readOnlyPreview){
      res.writeHead(405,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{code:'TEST_READ_ONLY',message:'Synthetic browser harness permits scoped reads or expressly opted-in package writes only.'}}));return;
     }
    }
    if(url.pathname==='/api/data')metrics.aggregateRequests++;
    if(await api(req,res))return;await frontend(req,res);assertEnvironmentIsolated();
   }catch{if(!res.headersSent){res.writeHead(500,{'Content-Type':'text/plain'});res.end('Isolated test request failed');}else res.end();}
  });
  return {origin,metrics,close,assertEnvironmentIsolated,sourceAvailability:(fte:boolean,kpi:boolean)=>{fteFailure=!fte;kpiFailure=!kpi;},
   seedSyntheticReplan:async()=>{
    if(!options.syntheticReplanReceipt)throw Error('Replan seed requires the opted-in synthetic fixture.');
    const envelope:Envelope={requestId:'synthetic-replan-browser-receipt',command:{type:'CREATE_PROJECT_PLAN',projectId:'empty',title:'Synthetic replan receipt',startDate:'2026-09-14',ownerId:'alice',teamId:'MASTER_ORDER_ALLOCATION',workstream:'MASTER_DATA',reviewedProjectVersion:1}};
    const result=await repository.transact(state=>applyCommand(state,'charlie',envelope,NOW,undefined,{syntheticReplan:{allowProjectReplan:true}}));
    return {envelope,result};
   },
   archiveSyntheticReplanProject:async()=>{
    if(!options.syntheticReplanReceipt)throw Error('Archive requires the opted-in synthetic fixture.');
    const envelope:Envelope={requestId:'synthetic-replan-browser-archive',command:{type:'ARCHIVE_PROJECT',id:'empty',version:1,archived:true}};
    return repository.transact(state=>applyCommand(state,'pm',envelope,NOW));
   },
   replanLedger:async()=>{
    if(!options.syntheticReplanReceipt)throw Error('Replan ledger requires the opted-in synthetic fixture.');
    const documents=await f.admin.query('select * from pm_workspace.pm_planning_documents where scope=$1 order by id',[scope]);
    const projects=await f.admin.query('select * from pm_workspace.pm_projects where scope=$1 order by id',[scope]);
    const tasks=await f.admin.query('select * from pm_workspace.pm_tasks where scope=$1 order by id',[scope]);
    const receipts=await f.admin.query('select * from pm_workspace.request_receipts where scope=$1 order by actor_id,request_id',[scope]);
    const requests=await f.admin.query('select * from pm_workspace.pm_event_requests where scope=$1 order by event_id',[scope]);
    const events=await f.admin.query('select * from pm_workspace.activity_events where scope=$1 order by id',[scope]);
    const memberships=await f.admin.query('select * from pm_workspace.pm_team_memberships where scope=$1 order by id',[scope]);
    return {documents:documents.rows,projects:projects.rows,tasks:tasks.rows,receipts:receipts.rows,requests:requests.rows,events:events.rows,memberships:memberships.rows};
   },
   teamRole:async(id:string,role:'TEAM_MEMBER'|'TEAM_PM')=>{await f.admin.query('update pm_workspace.pm_team_memberships set role=$3 where scope=$1 and member_id=$2',[scope,id,role]);},
   memberTeamActive:async(id:string,active:boolean)=>{await f.admin.query('update pm_workspace.pm_team_memberships set active=$3 where scope=$1 and member_id=$2',[scope,id,active]);},
   adminRole:async(admin:boolean)=>{await f.admin.query("update pm_workspace.pm_workspace_roles set role=$2 where scope=$1 and member_id='pm'",[scope,admin?'WORKSPACE_ADMIN':'USER']);},
   periodLedger:async()=>{
    if(!options.kpiPeriods||!options.allowKpiPeriodWrites)throw Error('Period ledger requires the opted-in synthetic fixture.');
    const cycles=await f.admin.query('select scope,id,team_id,period_scheme_id,month,version,body from pm_workspace.kpi_period_cycles order by scope,id');
    const measurements=await f.admin.query('select scope,cycle_id,kpi_id,input_key,revision,body from pm_workspace.kpi_period_measurements order by scope,cycle_id,kpi_id,input_key,revision');
    const audit=await f.admin.query('select scope,actor_id,request_id,cycle_id,body from pm_workspace.kpi_period_audit order by scope,actor_id,request_id');
    const receipts=await f.admin.query('select scope,actor_id,request_id,body from pm_workspace.kpi_period_receipts order by scope,actor_id,request_id');
    const publications=await f.admin.query('select scope,cycle_id,revision,body from pm_workspace.kpi_period_publications order by scope,cycle_id,revision');
    const legacy=await f.admin.query('select * from public.kpis order by id');
    return {cycles:cycles.rows,measurements:measurements.rows,audit:audit.rows,receipts:receipts.rows,publications:publications.rows,legacy:legacy.rows};
   },
   taskWriteEvidence:async(taskId:string,actorId:string,requestId:string)=>{
    if(!options.allowTaskWrites)throw Error('Task write evidence requires the opted-in synthetic fixture.');
    const task=await f.admin.query('select id,title,version from pm_workspace.pm_tasks where scope=$1 and id=$2',[scope,taskId]);
    const updates=await f.admin.query('select id,"taskId","authorId",kind,message from pm_workspace.pm_task_updates where scope=$1 and "taskId"=$2 order by id',[scope,taskId]);
    const receipts=await f.admin.query('select actor_id,request_id,request_hash,result from pm_workspace.request_receipts where scope=$1 and actor_id=$2 and request_id=$3',[scope,actorId,requestId]);
    const audit=await f.admin.query('select a.actor_id,a.action,a.entity_id,r.request_id from pm_workspace.pm_event_requests r join pm_workspace.activity_events a on a.scope=r.scope and a.id=r.event_id where r.scope=$1 and r.request_id=$2 order by a.id',[scope,requestId]);
    const membership=await f.admin.query('select active,version from pm_workspace.pm_team_memberships where scope=$1 and member_id=$2 and team_id=$3',[scope,actorId,'MASTER_ORDER_ALLOCATION']);
    return {task:task.rows,updates:updates.rows,receipts:receipts.rows,audit:audit.rows,membership:membership.rows};
   },
   bauWriteEvidence:async()=>{
    if(!options.allowBauWrites)throw Error('BAU write evidence requires the opted-in synthetic fixture.');
    const tables=['bau_schedules','bau_schedule_versions','bau_occurrences','bau_receipts','pm_tasks','activity_events','pm_event_requests'];
    const evidence:Record<string,unknown[]>={};
    for(const table of tables){
     const rows=await f.admin.query('select to_jsonb(t) as row from pm_workspace.'+table+' t where scope=$1 order by to_jsonb(t)::text collate "C"',[scope]);
     evidence[table]=rows.rows.map(({row})=>row);
    }
    return evidence;
   },
   runtimeRoot};
 }catch(error){await close();throw error;}
}
