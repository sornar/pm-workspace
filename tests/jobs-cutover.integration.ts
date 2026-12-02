import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import {Pool} from 'pg';
import {createAutomationRuntime} from '../server/automation-runtime.ts';
import {GoogleGroupsProvisioner,type GoogleGroupDirectory} from '../server/google-groups.ts';
import {createApiHandler} from '../server/http.ts';
import {PostgresStateStore,readPmState,writePmState} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {createWebhookOutboxDelivery} from '../server/webhook-outbox.ts';
import {claimCutover,PostgresWriteCutover,reserveInternalWrite,type KpiWriteIntent} from '../server/write-cutover.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {emptyProvisioningState} from '../src/domain/provisioning.ts';
import {fail} from '../src/domain/validation.ts';
import {fixture,NOW,task} from './fixtures.ts';
import {postgresFixture} from './support/postgres-fixture.ts';

const scope='test-jobs-cutover';
const secret='local-only-jobs-fixture-session-secret';
const cronSecret='local-only-jobs-fixture-cron-authority';
const syncPath='/api/internal/provisioning/google-groups/sync';
const tickPath='/api/internal/automation/tick';

function gate(){
 let open!:()=>void;
 const waiting=new Promise<void>(resolve=>{open=resolve;});
 return {waiting,open};
}

async function reached(entered:Promise<void>,request:Promise<Response>){
 await Promise.race([entered,request.then(res=>{throw new Error(`Request finished before the fixture pause with status ${res.status}`);})]);
}

async function held(res:Response){
 assert.equal(res.status,503);
 assert.equal(res.headers.get('cache-control'),'no-store');
 assert.equal(await res.text(),'');
}

test('Job cutover: Directory pause, committed cron parent and fenced fallback',async()=>{
 const f=await postgresFixture(),roles:string[]=[],pools:Pool[]=[],servers:Server[]=[];
 const directoryWaiting=gate(),directoryResume=gate(),parentCommitted=gate(),deliveryResume=gate();
 let pauseDirectory=false,failDirectory=false,pauseDelivery=false,directoryCalls=0,transportCalls=0,dnsCalls=0;
 let firstParent:KpiWriteIntent|undefined;

 const directory:GoogleGroupDirectory={async listMembers(group,page){
  assert.equal(group,'native-jobs-group');
  directoryCalls++;
  if(failDirectory)fail('UPSTREAM','Synthetic Directory unavailable.',503);
  if(pauseDirectory){
   if(!page)return {members:[],nextPageToken:'fixture-page-two'};
   assert.equal(page,'fixture-page-two');
   directoryWaiting.open();
   await directoryResume.waiting;
   return {members:[{email:'bob@gmail.com',type:'USER'}]};
  }
  return {members:[{email:'alice@gmail.com',type:'USER'}]};
 }};

 const initial=materializeCurrent(fixture());
 initial.tasks=[task('overdue-native-job','alice',{dueDate:'2026-08-01'})];
 initial.access={...emptyAccessState(),workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
  cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 initial.provisioning={...emptyProvisioningState(),mode:'GOOGLE_GROUP',version:1,updatedAt:NOW,updatedBy:'pm',
  groupMappings:[{id:'map-native-jobs',externalId:'native-jobs-group',displayName:'Native jobs',source:'GOOGLE_GROUP',role:'TEAM_MEMBER',teamId:'MASTER_ORDER_ALLOCATION',version:1,createdAt:NOW,updatedAt:NOW}]};
 initial.automation=emptyAutomationState();
 initial.automation.endpoints.push({id:'job-endpoint',name:'Synthetic only',url:'https://jobs-fixture.example.invalid/hooks',encryptedSecret:'v1.local-synthetic',active:true,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null});
 initial.automation.rules.push({id:'job-rule',teamId:null,name:'Overdue task',enabled:true,condition:{type:'TASK_OVERDUE_FOR',days:1},
  effects:[{type:'IN_APP',audience:'OWNER'},{type:'WEBHOOK',endpointId:'job-endpoint'}],version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null});

 async function login(capability:'pm_workspace_writer'|'pm_kpi_server'|'pm_cutover_ingress'){
  const name='pm_jobs_'+randomBytes(6).toString('hex'),password=randomBytes(24).toString('hex');
  await f.admin.query(`create role ${name} login password '${password}' nosuperuser nocreatedb nocreaterole inherit nobypassrls`);
  roles.push(name);
  await f.admin.query(`grant ${capability} to ${name}`);
  const address=new URL(f.adminUrl);address.username=name;address.password=password;
  const pool=new Pool({connectionString:address.href,ssl:false,max:2});pools.push(pool);
  return {name,pool};
 }

 async function surface(writer:Pool,ingress:Pool,retained=false){
  const control=new PostgresWriteCutover(ingress,writer,scope);
  const store=new PostgresStateStore('postgresql://fixture:fixture@fixture.supabase.co/postgres',scope,writer,control);
  const repository=new Repository(store),cfg={mode:'google' as const,origin:'http://127.0.0.1',secret,cronSecret,googleClientId:'synthetic'};
  const delivery=createWebhookOutboxDelivery(repository,'local-synthetic-encryption-key-never-used',{
   resolver:async()=>{dnsCalls++;throw new Error('Guarded jobs fixture cannot resolve outbound hosts');},
   transport:async()=>{transportCalls++;throw new Error('Guarded jobs fixture cannot send');},
  });
  const automationRuntime=createAutomationRuntime(repository,scope,{async deliverDue(now,parent){
   if(retained&&pauseDelivery){firstParent=parent;parentCommitted.open();await deliveryResume.waiting;}
   return delivery.deliverDue(now,parent);
  }});
  const handle=createApiHandler(cfg,repository,undefined,undefined,store.loginLimiter,{log:()=>{}},
   {automationRuntime,googleGroups:new GoogleGroupsProvisioner(repository,directory)});
  const server=createServer((req,res)=>{void handle(req,res);});servers.push(server);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  return {control,delivery,request:(path:string,authority=cronSecret)=>fetch(cfg.origin+path,
   {headers:{Authorization:'Bearer '+authority},signal:AbortSignal.timeout(25_000)})};
 }

 const close=()=>f.admin.query('select pm_cutover.close_generation()');
 const open=(deployment:string)=>f.admin.query('select pm_cutover.reopen($1,$2)',[deployment,scope]);
 const admissions=async(lane:string)=>{
  const result=await f.admin.query('select request,status,epoch from pm_cutover.admission where scope=$1 and lane=$2 order by ordinal',[scope,lane]);
  return result.rows.map(row=>({request:String(row.request),status:String(row.status),epoch:Number(row.epoch)}));
 };

 try{
  console.log('fixture-checkpoint seed');
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'isolated jobs')",[scope]);
  const empty={...structuredClone(initial),members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],access:undefined,provisioning:undefined,automation:undefined};
  await f.admin.query('begin');await writePmState(f.admin,scope,empty,initial);await f.admin.query('commit');
  const currentWriter=await login('pm_workspace_writer'),currentIngress=await login('pm_cutover_ingress');
  const fallbackWriter=await login('pm_workspace_writer'),fallbackIngress=await login('pm_cutover_ingress'),fallbackKpi=await login('pm_kpi_server');
  const current=await surface(currentWriter.pool,currentIngress.pool,true),fallback=await surface(fallbackWriter.pool,fallbackIngress.pool);
  await close();
  for(const [deployment,writer,ingress,kpi] of [['jobs-current',currentWriter.name,currentIngress.name,new URL(f.runtimeUrl).username],
   ['jobs-fallback',fallbackWriter.name,fallbackIngress.name,fallbackKpi.name]]){
   for(const [loginName,capability] of [[writer,'workspace'],[ingress,'ingress'],[kpi,'kpi']]){
    await f.admin.query('select pm_cutover.register_writer($1,$2,$3,$4)',[loginName,capability,scope,deployment]);
   }
  }
  console.log('fixture-checkpoint first-close');
  await held(await current.request(syncPath));
  await held(await current.request(tickPath));
  assert.equal(directoryCalls,0);
  for(const lane of ['classic','period','workspace','bau','auth','scim','limiter','google_groups','automation']){
   await f.admin.query("select pm_cutover.resolve_inherited_hold('*',$1,'synthetic prior cohort was verified')",[lane]);
  }
  await open('jobs-current');
  assert.equal((await current.request(syncPath,'wrong-authority')).status,401);
  assert.equal((await current.request(tickPath,'wrong-authority')).status,401);
  assert.equal((await admissions('google_groups')).length,0);
  assert.equal((await admissions('automation')).length,0);

  console.log('fixture-checkpoint known-google-sync');
  const synced=await current.request(syncPath);assert.equal(synced.status,200);
  assert.deepEqual(await synced.json(),{run:{groups:1,members:1,assignments:1}});
  const syncId=synced.headers.get('x-request-id');
  assert.deepEqual(await admissions('google_groups'),[{request:syncId+'.sync',status:'committed',epoch:1}]);
  assert.deepEqual((await readPmState(f.admin,scope)).provisioning?.assignments.map(row=>[row.source,row.memberId]),[['GOOGLE_GROUP','alice']]);
  failDirectory=true;
  const unavailable=await current.request(syncPath);
  assert.equal(unavailable.status,503);
  assert.equal((await unavailable.json()).error.code,'UPSTREAM');
  assert.equal((await admissions('google_groups')).at(-1)?.status,'rejected');
  failDirectory=false;

  console.log('fixture-checkpoint paused-google-and-tick');
  pauseDirectory=true;
  const retainedGroup=current.request(syncPath);
  await reached(directoryWaiting.waiting,retainedGroup);
  assert.deepEqual((await admissions('google_groups')).map(row=>row.status),['committed','rejected','reserved']);
  pauseDelivery=true;
  const retainedCron=current.request(tickPath);
  await reached(parentCommitted.waiting,retainedCron);
  assert.ok(firstParent);
  const parentId=firstParent.requestId.split('.')[0];
  assert.deepEqual(await admissions('automation'),[{request:parentId+'.tick',status:'committed',epoch:1}]);
  const beforeClose=(await readPmState(f.admin,scope)).automation!;
  assert.deepEqual(beforeClose.runs.map(row=>[row.id,row.status]),[['run_'+parentId,'COMPLETED']]);
  assert.equal(beforeClose.occurrences.length,1);
  assert.equal(beforeClose.notifications.length,1);
  assert.deepEqual(beforeClose.outbox.map(row=>[row.status,row.attempts,row.leaseToken]),[['PENDING',0,null]]);
  await assert.rejects(currentWriter.pool.query("update pm_workspace.pm_webhook_outbox set lease_token='not-admitted' where scope=$1",[scope]),{code:'55000'});

  console.log('fixture-checkpoint fallback');
  await close();
  await held(await current.request(syncPath));
  await held(await current.request(tickPath));
  await open('jobs-fallback');
  directoryResume.open();
  deliveryResume.open();
  await held(await retainedGroup);
  const parentResponse=await retainedCron;assert.equal(parentResponse.status,200);
  assert.equal((await parentResponse.json()).run.id,'run_'+parentId);
  assert.deepEqual((await admissions('google_groups')).map(row=>row.status),['committed','rejected','quarantined']);
  const beforeHeldGroup=directoryCalls;
  await held(await fallback.request(syncPath));
  assert.equal(directoryCalls,beforeHeldGroup);
  const fallbackRun=await fallback.request(tickPath);assert.equal(fallbackRun.status,200);
  const fallbackId=fallbackRun.headers.get('x-request-id');
  assert.equal((await fallbackRun.json()).run.id,'run_'+fallbackId);
  assert.deepEqual(await admissions('automation'),[{request:parentId+'.tick',status:'committed',epoch:1},{request:fallbackId+'.tick',status:'committed',epoch:2}]);
  const final=await readPmState(f.admin,scope);
  assert.deepEqual(final.provisioning?.assignments.map(row=>row.memberId),['alice']);
  assert.equal(final.automation?.occurrences.length,1);
  assert.equal(final.automation?.notifications.length,1);
  assert.deepEqual(final.automation?.outbox,beforeClose.outbox);
  await assert.rejects(fallback.delivery.deliverDue(undefined,firstParent),{code:'WRITE_CUTOVER_HELD'});
  assert.equal(dnsCalls,0);
  assert.equal(transportCalls,0);

  console.log('fixture-checkpoint missing-native-anchor');
  const intent=await reserveInternalWrite(fallback.control,secret,'automation','tick',randomUUID());
  assert.ok(intent);
  const client=await fallbackWriter.pool.connect();
  try{
   await client.query('begin');
   await claimCutover(client,scope,intent);
   await assert.rejects(client.query('select pm_cutover.complete_internal($1,$2,$3,$4,$5)',
    [scope,intent.lane,intent.actorId,intent.requestId,intent.digest]),{code:'55000'});
  }finally{try{await client.query('rollback');}finally{client.release();}}
  assert.equal((await admissions('automation')).at(-1)?.status,'reserved');
 }finally{
  directoryResume.open();
  deliveryResume.open();
  await Promise.all(servers.map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));
  await Promise.all(pools.map(pool=>pool.end()));
  try{for(const role of roles)await f.admin.query(`drop role ${role}`);}finally{await f.close();}
 }
});
