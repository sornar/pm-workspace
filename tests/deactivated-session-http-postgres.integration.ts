import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {emptyFteState,type State,type Command} from '../src/domain/model.ts';
import {PostgresStateStore,writePmState} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {PostgresKpiStore} from '../server/kpi-store.ts';

const scope='synthetic-deactivated-http', alice='alice', admin='pm';
const saveId='synthetic-deactivated-save-001', freshId='synthetic-deactivated-save-fresh-001', disableId='synthetic-deactivated-disable-001';
const save:Command={type:'SAVE_VIEW',documentVersion:0,name:'Synthetic view',surface:'tasks',params:{queue:'overdue'}};
const fresh:Command={type:'SAVE_VIEW',documentVersion:1,name:'Second synthetic view',surface:'tasks',params:{queue:'overdue'}};
const disable:Command={type:'UPDATE_MEMBER',id:alice,version:1,active:false};
const original={requestId:saveId,command:save};
const freshEnvelope={requestId:freshId,command:fresh};
const disableEnvelope={requestId:disableId,command:disable};
// Independent Python SHA-256 vectors for the canonical synthetic commands.
const saveHash='16013d8d7f8923dace0685a98b2b791c152ed22543501d02360fec2992cf644c';
const disableHash='641f2bcfad410b19ef329e469700df44c7a4b84a2c76d4a165ec1f72f3882f34';

// Every scope-limited row, including all columns, is included in the fingerprint.
const tables=[
 ['pm_members','id'],['pm_user_preferences','id'],['pm_member_logins','id'],
 ['pm_workspace_roles','id'],['pm_team_memberships','id'],['pm_access_cutover','scope'],
 ['request_receipts','actor_id,request_id'],['activity_events','id'],['pm_event_requests','event_id']
] as const;

test('deactivated original session is denied over HTTP and PostgreSQL',{timeout:180000},async()=>{
 const db=await postgresFixture();
 let server:ReturnType<typeof createServer>|undefined;
 try{
  const fixtureRole=new URL(db.runtimeUrl).username;
  assert.match(fixtureRole,/^pm_test_[a-f0-9]{12}$/);
  await db.admin.query(`grant pm_workspace_writer to ${fixtureRole}`);
  await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic-deactivated-http')",[scope]);
  const state=materializeCurrent(fixture());
  state.members.forEach(row=>{row.name=row.id+' [SIMULATED]';row.email=row.id+'@example.invalid';row.googleSub='synthetic-sub-'+row.id;});
  state.tasks=[];state.links=[];state.updates=[];
  state.access={workspaceRoles:[{id:'admin-pm',memberId:admin,role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
   teamMemberships:[
    {id:'alice-team',memberId:alice,teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
    {id:'pm-team',memberId:admin,teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}
   ],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:admin}};
  const empty:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
  await db.admin.query('begin');
  try{await writePmState(db.admin,scope,empty,state);await db.admin.query('commit');}
  catch(error){await db.admin.query('rollback');throw error;}
  await db.admin.query('insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::json,$14,$15,$16::json)',
   [101,'Synthetic visible KPI','alice','MASTER&ORDER ALLOCATION','MASTER_ORDER_ALLOCATION','',10,7,'%', '2026-01-01','2026-12-31','','{}',1,3,'{}']);

  const repository=new Repository(Object.assign(Object.create(PostgresStateStore.prototype),{scope,pool:db.pool,active:null}) as PostgresStateStore);
  const cfg={mode:'google' as const,origin:'http://127.0.0.1',secret:'synthetic-deactivated-http-secret-longer-than-32-bytes',googleClientId:'synthetic',workspaceId:scope};
  const kpis=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres',scope,db.pool);
  const handler=createApiHandler(cfg,repository,undefined,kpis,undefined,{log:()=>{}});
  server=createServer((req,res)=>{void handler(req,res);});
  await new Promise<void>((resolve,reject)=>{server!.once('error',reject);server!.listen(0,'127.0.0.1',resolve);});
  cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const aliceMember=state.members.find(row=>row.id===alice), adminMember=state.members.find(row=>row.id===admin);
  assert.ok(aliceMember);assert.ok(adminMember);
  assert.equal(aliceMember.role,'MEMBER');assert.equal(aliceMember.active,true);assert.equal(aliceMember.version,1);
  assert.equal(adminMember.role,'PM');assert.equal(adminMember.active,true);
  const sessions={alice:issueSession(aliceMember,cfg.secret),pm:issueSession(adminMember,cfg.secret)};
  const persistedActor=await db.admin.query('select id,active,version,"googleSub",email,role from pm_workspace.pm_members where scope=$1 and id=$2',[scope,alice]);
  assert.deepEqual(persistedActor.rows,[{id:alice,active:true,version:1,googleSub:'synthetic-sub-alice',email:'alice@example.invalid',role:'MEMBER'}]);

  const request=async(actor:'alice'|'pm',path:string,body?:unknown)=>{
   const signed=sessions[actor];
   const response=await fetch(cfg.origin+path,{method:body===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{
    Origin:cfg.origin,Cookie:'pm_session='+signed.token,
    ...(body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':signed.claims.csrf})
   },...(body===undefined?{}:{body:JSON.stringify(body)})});
   const cookies=response.headers.getSetCookie();
   for(const cookie of cookies){
    const pair=cookie.split(';',1)[0], index=pair.indexOf('=');
    assert.ok(index>0,'malformed Set-Cookie');
    const name=pair.slice(0,index).trim();
    assert.match(name,/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);
    assert.notEqual(name,'pm_session','session cookie was replaced or cleared');
   }
   const bytes=Buffer.from(await response.arrayBuffer());assert.ok(bytes.length<=1_000_000);
   const parsed=JSON.parse(bytes.toString('utf8'));
   // The server emits JSON.stringify output. A round-trip catches duplicate
   // keys, a BOM, invalid UTF-8 and noncanonical extra content on every path.
   assert.deepEqual(bytes,Buffer.from(JSON.stringify(parsed),'utf8'));
   if(actor==='alice'&&response.status===403){
    assert.deepEqual(bytes,Buffer.from(JSON.stringify({error:{code:'FORBIDDEN',message:'บัญชีไม่มีสิทธิ์ใช้งาน'}}),'utf8'));
    assert.equal(cookies.length,0);
    const allowed:Record<string,RegExp>={
     'x-request-id':/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
     'x-content-type-options':/^nosniff$/,'x-frame-options':/^DENY$/,
     'referrer-policy':/^strict-origin-when-cross-origin$/,'content-type':/^application\/json; charset=utf-8$/,
     'cache-control':/^no-store$/,'date':/^[A-Za-z0-9,: ]+ GMT$/,
     'connection':/^(keep-alive|close)$/,'keep-alive':/^timeout=\d+$/,
     'content-length':/^\d+$/,'transfer-encoding':/^chunked$/
    };
    for(const [name,value] of response.headers){
     assert.ok(allowed[name],`Unexpected denial header ${name}`);assert.match(value,allowed[name]);
    }
   }
   return {status:response.status,body:parsed,sessionIssued:false};
  };
  // A live positive control makes a configured, working KPI read a precondition.
  const positiveKpi=await request('alice','/api/kpi/records');
  assert.equal(positiveKpi.status,200);assert.equal(positiveKpi.body.length,1);
  assert.deepEqual({id:positiveKpi.body[0].id,name:positiveKpi.body[0].name,team_id:positiveKpi.body[0].team_id,actual:positiveKpi.body[0].actual},
   {id:101,name:'Synthetic visible KPI',team_id:'MASTER_ORDER_ALLOCATION',actual:7});

  type Rows=Record<string,unknown[]>;
  const observations:{snapshot:Rows;value:{applicantId:string;applicantActive:boolean;viewCount:number;viewAuditCount:number;stateFingerprint:string}}[]=[];
  const collectSnapshot=async(record:boolean)=>{
   await db.admin.query('begin isolation level repeatable read read only');
   try{
    const snapshot:Rows={};
    for(const [name,order] of tables){
     const result=await db.admin.query(`select to_jsonb(r) as row from pm_workspace.${name} r where scope=$1 order by ${order}`,[scope]);
     snapshot[name]=result.rows.map(row=>row.row);
    }
    snapshot.public_kpis=(await db.admin.query('select to_jsonb(r) as row from public.kpis r order by id')).rows.map(row=>row.row);
    const member=await db.admin.query('select id,active from pm_workspace.pm_members where scope=$1 and id=$2',[scope,alice]);
    assert.equal(member.rowCount,1);
    const views=await db.admin.query("select coalesce((select jsonb_array_length(document->'savedViews') from pm_workspace.pm_user_preferences where scope=$1 and id=$2),0)::int as n",[scope,alice]);
    const audit=await db.admin.query("select count(*)::int as n from pm_workspace.activity_events where scope=$1 and actor_id=$2 and action='SAVE_VIEW'",[scope,alice]);
    const value={applicantId:member.rows[0].id as string,applicantActive:member.rows[0].active as boolean,
     viewCount:views.rows[0].n as number,viewAuditCount:audit.rows[0].n as number,
     stateFingerprint:createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')};
    await db.admin.query('commit');
    if(record)observations.push({snapshot,value});return {snapshot,value};
   }catch(error){await db.admin.query('rollback');throw error;}
  };
  const observeLifecycle=async()=> (await collectSnapshot(true)).value;
  const assertDisabledUnchanged=async()=>{
   assert.equal(observations.length,3);
   assert.deepEqual((await collectSnapshot(false)).snapshot,observations[2].snapshot);
  };

  const receiptEvidence=async(actor:string,id:string,command:Command,hash:string,result:unknown)=>{
   const receipt=await db.admin.query('select actor_id,request_id,request_hash,result from pm_workspace.request_receipts where scope=$1 and actor_id=$2 and request_id=$3',[scope,actor,id]);
   assert.deepEqual(receipt.rows,[{actor_id:actor,request_id:id,request_hash:hash,result}]);
   const audit=await db.admin.query('select a.actor_id,a.action,a.entity_id,r.request_id,r.request_hash,r.result from pm_workspace.pm_event_requests r join pm_workspace.activity_events a on a.scope=r.scope and a.id=r.event_id where r.scope=$1 and r.request_id=$2 order by r.event_id',[scope,id]);
   assert.deepEqual(audit.rows,[{actor_id:actor,action:command.type,entity_id:alice,request_id:id,request_hash:hash,result}]);
  };
  const adapter={
   observeLifecycle,
   async status(){
    const response=await request('alice','/api/auth/status');
    assert.equal(response.body.csrf,sessions.alice.claims.csrf);assert.equal(response.body.expiresAt,sessions.alice.claims.exp);
    if(observations.length===3)await assertDisabledUnchanged();
    return response;
   },
   async access(kind:string){
    if(kind==='data'||kind==='kpi'){
     const response=await request('alice',kind==='data'?'/api/data':'/api/kpi/records');
     if(observations.length===3){assert.equal(response.status,403);await assertDisabledUnchanged();}
     return response;
    }
    if(kind==='write'){
     const response=await request('alice','/api/commands',original);
     assert.equal(response.status,200);assert.deepEqual(response.body,{result:{id:alice,version:1}});
     await receiptEvidence(alice,saveId,save,saveHash,response.body.result);return response;
    }
    if(kind==='writeReplay'||kind==='writeFresh'){
     const response=await request('alice','/api/commands',kind==='writeReplay'?original:freshEnvelope);
     assert.equal(response.status,403);await assertDisabledUnchanged();return response;
    }
    throw new Error('unexpected access kind '+kind);
   },
   async disable(){
    const response=await request('pm','/api/commands',disableEnvelope);
    assert.equal(response.status,200);assert.deepEqual(response.body,{result:{id:alice,version:2}});
    await receiptEvidence(admin,disableId,disable,disableHash,response.body.result);
    const row=await db.admin.query('select active,version from pm_workspace.pm_members where scope=$1 and id=$2',[scope,alice]);
    assert.deepEqual(row.rows,[{active:false,version:2}]);return response;
   }
  };
  const trace:{operation:string;kind?:string;httpStatus?:number;accountStatus?:string;errorCode?:string}[]=[];
  const errors:unknown[]=[];
  const wrap=<A extends unknown[],R>(name:string,fn:(...args:A)=>Promise<R>)=>async(...args:A):Promise<R>=>{
   try{
    const value=await fn(...args);
    const response=value as {status?:unknown;body?:{status?:unknown;error?:{code?:unknown}}};
    trace.push({operation:name,...(typeof args[0]==='string'?{kind:args[0]}:{}),
     ...(typeof response?.status==='number'?{httpStatus:response.status}:{}),
     ...(typeof response?.body?.status==='string'?{accountStatus:response.body.status}:{}),
     ...(typeof response?.body?.error?.code==='string'?{errorCode:response.body.error.code}:{})});
    return value;
   }catch(error){errors.push(error);throw error;}
  };
  const traced={observeLifecycle:wrap('observeLifecycle',adapter.observeLifecycle),status:wrap('status',adapter.status),
   access:wrap('access',adapter.access),disable:wrap('disable',adapter.disable)};
  const scenarioUrl=new URL('../tools/observer-local/tests/acceptance/deactivated-session.mjs',import.meta.url).href;
  const {runDeactivatedSessionDiagnostic}=await import(scenarioUrl) as {
   runDeactivatedSessionDiagnostic:(transport:typeof traced)=>Promise<{scenario:string;status:string;releaseEvidence:boolean}>
  };
  const result=await runDeactivatedSessionDiagnostic(traced);
  if(errors.length)throw errors[0];
  assert.deepEqual(result,{scenario:'AUTH02-DEACTIVATED-SESSION-01',status:'PASS_DIAGNOSTIC',releaseEvidence:false});
  assert.deepEqual(trace,[
   {operation:'observeLifecycle'},
   {operation:'status',httpStatus:200,accountStatus:'authenticated'},
   {operation:'access',kind:'data',httpStatus:200},
   {operation:'access',kind:'write',httpStatus:200},
   {operation:'observeLifecycle'},
   {operation:'disable',httpStatus:200},
   {operation:'observeLifecycle'},
   {operation:'access',kind:'data',httpStatus:403,errorCode:'FORBIDDEN'},
   {operation:'access',kind:'kpi',httpStatus:403,errorCode:'FORBIDDEN'},
   {operation:'access',kind:'writeReplay',httpStatus:403,errorCode:'FORBIDDEN'},
   {operation:'access',kind:'writeFresh',httpStatus:403,errorCode:'FORBIDDEN'},
   {operation:'status',httpStatus:200,accountStatus:'rejected'},
   {operation:'observeLifecycle'}
  ]);
  assert.equal(observations.length,4);
  const [before,written,disabled,after]=observations;
  assert.equal(before.value.applicantId,alice);assert.equal(before.value.applicantActive,true);
  assert.equal(before.value.viewCount,0);assert.equal(before.value.viewAuditCount,0);
  assert.equal(written.value.viewCount,before.value.viewCount+1);
  assert.equal(written.value.viewAuditCount,before.value.viewAuditCount+1);
  assert.equal(disabled.value.applicantActive,false);
  assert.notEqual(disabled.value.stateFingerprint,written.value.stateFingerprint);
  assert.deepEqual(after.snapshot,disabled.snapshot);
  assert.deepEqual(after.value,disabled.value);
  const originalEvidence=(snapshot:Rows)=>{
   const receipts=(snapshot.request_receipts as Record<string,unknown>[]).filter(row=>row.actor_id===alice&&row.request_id===saveId);
   const links=(snapshot.pm_event_requests as Record<string,unknown>[]).filter(row=>row.request_id===saveId);
   const ids=new Set(links.map(row=>row.event_id));
   const audit=(snapshot.activity_events as Record<string,unknown>[]).filter(row=>ids.has(row.id));
   assert.equal(receipts.length,1);assert.equal(links.length,1);assert.equal(audit.length,1);
   return {receipts,links,audit};
  };
  assert.deepEqual(originalEvidence(disabled.snapshot),originalEvidence(written.snapshot));
  const preferences=await db.admin.query<{document:{version:number;savedViews:Array<{id:string;name:string;surface:string;params:unknown}>}}>(
   'select document from pm_workspace.pm_user_preferences where scope=$1 and id=$2',[scope,alice]);
  assert.equal(preferences.rowCount,1);
  const document=preferences.rows[0].document;
  assert.equal(document.version,1);assert.equal(document.savedViews.length,1);
  assert.match(document.savedViews[0].id,/^view_[a-f0-9-]+$/);
  assert.equal(document.savedViews[0].name,'Synthetic view');assert.equal(document.savedViews[0].surface,'tasks');
  assert.deepEqual(document.savedViews[0].params,{queue:'overdue'});
  const deniedReceipt=await db.admin.query('select actor_id,request_id from pm_workspace.request_receipts where scope=$1 and actor_id=$2 and request_id=$3',[scope,alice,freshId]);
  assert.equal(deniedReceipt.rowCount,0);
 }finally{
  if(server)await new Promise<void>(resolve=>{server!.closeAllConnections();server!.close(()=>resolve());});
  await db.close();
 }
});
