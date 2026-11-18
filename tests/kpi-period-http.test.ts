import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {MemoryKpiPeriodStore,type KpiPeriodStore} from '../server/kpi-period-store.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {fixture,member} from './fixtures.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';
import {parseKpiPeriodEnvelope} from '../src/domain/kpi-period-envelope.ts';

const at='2026-10-09T03:00:00Z';
const definition=(kpiId=101)=>({kpiId,definitionVersion:1,title:kpiId===101?'Quality':'Hidden quality',unit:'%',
 aggregation:'RATIO_OF_SUMS',direction:'HIGHER_IS_BETTER',target:'99.5',weightBps:10000,
 editorIds:[kpiId===101?'alice':'bob'],slots:[{inputKey:'monthly',required:true,sourceContract:'certified-monthly'}]});
const create=(id='cycle-a',teamId='TEAM_A',kpiId=101)=>({requestId:'create-'+id,
 command:{type:'CREATE_KPI_CYCLE',id,teamId,periodSchemeId:id,month:'2026-10',manifest:[definition(kpiId)]}});
const save=()=>({requestId:'save-http-001',cycleId:'cycle-a',command:{type:'SAVE_KPI_MEASUREMENT',version:1,kpiId:101,
 observation:{inputKey:'monthly',sourceKey:'PRIVATE_SOURCE_KEY',numerator:'0',denominator:'100'},
 evidence:{reference:'https://private.invalid/report?credential=SECRET_MARKER',contentHash:'a'.repeat(64)},attested:true,reason:''}});
async function harness(configured=true){
 const state=fixture();state.members=[member('admin'),member('pm'),member('alice'),member('bob')];
 const access=emptyAccessState();access.cutover={mode:'ENFORCED',version:1,updatedAt:at,updatedBy:'admin'};
 access.workspaceRoles=[{id:'admin-role',memberId:'admin',role:'WORKSPACE_ADMIN',version:1,createdAt:at,updatedAt:at}];
 access.teamMemberships=['pm','alice','bob'].map(id=>({id:'tm-'+id,memberId:id,teamId:id==='bob'?'TEAM_B':'TEAM_A',
  role:id==='pm'?'TEAM_PM' as const:'TEAM_MEMBER' as const,active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL' as const}));
 state.access=access;
 const memory=new MemoryKpiPeriodStore({scope:'http-fixture',members:state.members,access,activeTeamIds:['TEAM_A','TEAM_B'],
  kpis:[101,202].map(id=>({id,teamId:id===101?'TEAM_A':'TEAM_B',title:id===101?'Quality':'Hidden quality',unit:'%',definitionVersion:1,target:'99.5'}))});
 let subjectChanged=false,unavailable=false;
 const store:KpiPeriodStore={scope:memory.scope,transaction:async(scope,work)=>{
  if(unavailable)throw Error('PRIVATE_BACKEND_ERROR');
  return memory.transaction(scope,tx=>work({...tx,context:async actorId=>{
   const ctx=await tx.context(actorId);if(subjectChanged)ctx.actor.googleSub='new-bound-subject';return ctx;
  }}));
 }};
 const service=new KpiPeriodService(store);
 await service.execute('pm',create(),at);
 const cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'http-period-test-secret-at-least-thirty-two',googleClientId:''};
 const repository=new Repository(new MemoryStore(state));
 const handler=createApiHandler(cfg,repository,undefined,new DemoKpiStore(),undefined,{log:()=>{}},configured?{kpiPeriods:service}:{});
 const server=createServer((req,res)=>{void handler(req,res);});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const sessions=Object.fromEntries(state.members.map(m=>[m.id,issueSession(m,cfg.secret)]));
 const request=async(path:string,actor='alice',data?:unknown,headers:Record<string,string>={})=>{
  const session=sessions[actor];
  return fetch(cfg.origin+path,{method:data===undefined?'GET':'POST',headers:{
   ...(session?{Cookie:'pm_session='+session.token,'X-CSRF-Token':session.claims.csrf}:{}),
   Origin:cfg.origin,'Content-Type':'application/json',...headers},...(data===undefined?{}:{body:JSON.stringify(data)})});
 };
 return {memory,service,request,origin:cfg.origin,rotate:()=>{subjectChanged=true;},fail:()=>{unavailable=true;},
  close:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}

test('KP1 bound outcome HTTP rechecks identity and binds workspace, request and full command',async()=>{
 const h=await harness();try{
  const input=save(),endpoint='/api/kpi-periods/outcome/check';
  assert.equal((await h.request('/api/kpi-periods/commands','alice',input)).status,200);
  assert.equal((await h.request(endpoint,'alice')).status,405);
  assert.equal((await h.request(endpoint,'alice',input,{'X-CSRF-Token':''})).status,403);
  const response=await h.request(endpoint,'alice',input);
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  const outcome=await response.json();
  assert.deepEqual(outcome,{status:'completed',requestId:input.requestId,bindingVersion:1,
   commandHash:await envelopeDigest('period',parseKpiPeriodEnvelope(input)),result:{id:'cycle-a',version:2},actorId:'alice',workspaceId:'demo'});
  assert.doesNotMatch(JSON.stringify(outcome),/SECRET_MARKER|PRIVATE_SOURCE_KEY/);
  assert.equal((await h.request(endpoint,'bob',input)).status,403);
  assert.equal((await h.request(endpoint,'alice',{...input,command:{...input.command,version:2}})).status,409);
  h.rotate();assert.equal((await h.request(endpoint,'alice',input)).status,403);
 }finally{await h.close();}
});

test('KP1 bound outcome HTTP recovers a committed conflict without returning sensitive snapshots',async()=>{
 const h=await harness();try{
  const input=save();input.command.version=2;input.requestId='terminal-http-001';
  const sent=await h.request('/api/kpi-periods/commands','alice',input);assert.equal(sent.status,409);
  const response=await h.request('/api/kpi-periods/outcome/check','alice',input);
  assert.equal(response.status,200);const outcome=await response.json();
  assert.deepEqual(outcome,{status:'rejected',requestId:input.requestId,bindingVersion:1,
   commandHash:await envelopeDigest('period',parseKpiPeriodEnvelope(input)),error:{code:'CONFLICT',status:409},actorId:'alice',workspaceId:'demo'});
  assert.doesNotMatch(JSON.stringify(outcome),/SECRET_MARKER|PRIVATE_SOURCE_KEY/);
 }finally{await h.close();}
});

test('KP1 backfill HTTP preview is certified-source-only, Team-scoped, CSRF guarded and never writes',async()=>{
 const h=await harness();try{
  const certified={teamId:'TEAM_A',periodSchemeId:'cycle-a',startMonth:'2026-10',endMonth:'2026-10',
   sources:[{month:'2026-10',measurement:{kpiId:101,observation:{inputKey:'monthly',sourceKey:'certified-revised-source',numerator:'4',denominator:'100'},
    evidence:{reference:'https://private.invalid/certified?secret=NOT_PUBLIC',contentHash:'b'.repeat(64)},attested:true,reason:'Correct certified source'}}]};
  const endpoint='/api/kpi-periods/backfill/preview';
  const before=h.memory.measurementHistory().length,events=h.memory.auditEvents().length;
  assert.equal((await h.request(endpoint,'alice')).status,405);
  assert.equal((await h.request(endpoint,'anonymous',certified)).status,401);
  assert.equal((await h.request(endpoint,'bob',certified)).status,403);
  assert.equal((await h.request(endpoint,'alice',certified,{'X-CSRF-Token':''})).status,403);
  assert.equal((await h.request(endpoint,'alice',certified,{Origin:'https://evil.invalid'})).status,403);
  const response=await h.request(endpoint,'alice',certified);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const preview=await response.json();
  assert.deepEqual(preview.items.map((item:{action:string})=>item.action),['SAVE_READY']);
  assert.equal(preview.items[0].version,1);
  assert.doesNotMatch(JSON.stringify(preview),/NOT_PUBLIC|secret=|PRIVATE_SOURCE_KEY|certified-revised-source/);
  assert.equal(h.memory.measurementHistory().length,before);
  assert.equal(h.memory.auditEvents().length,events);
  const missing=await h.request(endpoint,'alice',{...certified,periodSchemeId:'new-manifest-needed'});
  assert.equal(missing.status,200);
  assert.equal((await missing.json()).items[0].action,'CREATE_REQUIRED');
  h.rotate();
  assert.equal((await h.request(endpoint,'alice',certified)).status,403);
 }finally{await h.close();}
});

test('KP1 backfill access HTTP checks current team read authority without requiring a complete draft',async()=>{
 const h=await harness();try{
  const path='/api/kpi-periods/backfill/access?teamId=TEAM_A',before=h.memory.measurementHistory().length,events=h.memory.auditEvents().length;
  assert.equal((await h.request(path,'anonymous')).status,401);
  assert.equal((await h.request(path,'bob')).status,403);
  assert.equal((await h.request('/api/kpi-periods/backfill/access?teamId=TEAM_B','alice')).status,403);
  assert.equal((await h.request('/api/kpi-periods/backfill/access?teamId=TEAM_MISSING','admin')).status,403);
  assert.equal((await h.request('/api/kpi-periods/catalog?teamId=TEAM_A','alice')).status,403,'team read is distinct from manager catalog access');
  for(const actor of ['alice','pm','admin']){
   const response=await h.request(path,actor);assert.equal(response.status,200,actor);assert.equal(response.headers.get('cache-control'),'no-store');
   assert.deepEqual(await response.json(),{teamId:'TEAM_A',sourceState:'ready'});
  }
  for(const suffix of ['', '?teamId=', '?teamId=TEAM_A&teamId=TEAM_A', '?teamId=TEAM_A&actor=admin'])
   assert.equal((await h.request('/api/kpi-periods/backfill/access'+suffix,'pm')).status,400,suffix);
  assert.equal((await h.request(path,'alice',{})).status,405);
  assert.equal(h.memory.measurementHistory().length,before);assert.equal(h.memory.auditEvents().length,events);
  h.rotate();assert.equal((await h.request(path,'alice')).status,403);
 }finally{await h.close();}
});

test('KP1 HTTP: bootstrap advertises only an actually configured period service',async()=>{
 for(const configured of [false,true]){
  const h=await harness(configured);try{
   const response=await h.request('/api/bootstrap');assert.equal(response.status,200);
   const data=await response.json();assert.equal(data.features.kpiPeriods,configured);
  }finally{await h.close();}
 }
});
test('KP1 editor HTTP: private inputs are scoped and signed subject is rechecked',async()=>{
 const h=await harness();try{
  await h.service.execute('alice',save(),at);
  const path='/api/kpi-periods/cycle-a/editor';
  assert.equal((await h.request(path,'anonymous')).status,401);
  const response=await h.request(path);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  const editor=await response.json();assert.deepEqual(editor.rows.map((row:{kpiId:number})=>row.kpiId),[101]);
  assert.equal(editor.rows[0].slots[0].measurement.observation.numerator,'0');
  assert.doesNotMatch(JSON.stringify(editor),/googleSub|sub-alice|admin-role/);
  assert.equal((await h.request(path,'bob')).status,403);
  assert.equal((await h.request(path,'alice',{})).status,405);
  h.rotate();assert.equal((await h.request(path)).status,403);
 }finally{await h.close();}
});
test('KP1 catalog HTTP: manager-only selected Team, bounded filters and unavailable reads',async()=>{
 const h=await harness();try{
  const path='/api/kpi-periods/catalog?teamId=TEAM_A&limit=1&offset=0';
  assert.equal((await h.request(path,'alice')).status,403);
  const response=await h.request(path,'pm');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  const catalog=await response.json();assert.equal(catalog.total,1);assert.deepEqual(catalog.items.map((row:{id:number})=>row.id),[101]);
  assert.deepEqual(catalog.members.map((row:{id:string})=>row.id),['alice','pm']);
  assert.doesNotMatch(JSON.stringify(catalog),/Hidden quality|googleSub|sub-pm/);
  for(const suffix of ['', '?teamId=', '?teamId=TEAM_A&teamId=TEAM_A', '?teamId=TEAM_A&limit=0', '?teamId=TEAM_A&offset=-1','?teamId=TEAM_A&actor=admin']){
   assert.equal((await h.request('/api/kpi-periods/catalog'+suffix,'pm')).status,400,suffix);
  }
  h.fail();assert.equal((await h.request(path,'pm')).status,503);
  assert.equal((await h.request('/api/kpi-periods/cycle-a/editor')).status,503);
 }finally{await h.close();}
});
test('KP1 HTTP: authenticated no-store list filters Teams before deterministic pagination',async()=>{
 const h=await harness();try{
  await h.service.execute('admin',create('aaa-hidden','TEAM_B',202),at);
  await h.service.execute('pm',create('cycle-b'),at);
  assert.equal((await h.request('/api/kpi-periods','anonymous')).status,401);
  const response=await h.request('/api/kpi-periods?limit=1&offset=0');assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');const page=await response.json();
  assert.equal(page.total,2);assert.deepEqual(page.items.map((r:{id:string})=>r.id),['cycle-a']);
  assert.equal(page.sourceState,'ready');assert.ok(Number.isFinite(Date.parse(page.checkedAt)));
  const second=await (await h.request('/api/kpi-periods?limit=1&offset=1')).json();
  assert.deepEqual(second.items.map((r:{id:string})=>r.id),['cycle-b']);
  const hidden=await (await h.request('/api/kpi-periods?teamId=TEAM_B')).json();assert.equal(hidden.total,0);
  assert.equal(page.items[0].capabilities.edit,true);assert.equal(page.items[0].capabilities.manage,false);
 }finally{await h.close();}
});
test('KP1 HTTP: equal-month IDs use the same binary order across memory and PostgreSQL',async()=>{
 const h=await harness();try{
  for(const id of ['a-score','Z-score']){const input=create(id);input.command.month='2026-09';await h.service.execute('pm',input,at);}
  const page=await (await h.request('/api/kpi-periods?month=2026-09')).json();
  assert.deepEqual(page.items.map((row:{id:string})=>row.id),['Z-score','a-score']);
 }finally{await h.close();}
});
test('KP1 HTTP: assigned Member records zero without gaining legacy current-KPI writes',async()=>{
 const h=await harness();try{
  const response=await h.request('/api/kpi-periods/commands','alice',save());assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{id:'cycle-a',version:2});
  const detail=await (await h.request('/api/kpi-periods/cycle-a')).json();
  assert.equal(detail.rows[0].aggregate.state,'RECORDED');assert.equal(detail.rows[0].aggregate.actual,0);
  assert.equal(detail.scorecard.finalScore,null);
  const serialized=JSON.stringify(detail);assert.doesNotMatch(serialized,/SECRET_MARKER|PRIVATE_SOURCE_KEY|googleSub|credential=|sourceContract/);
  assert.equal((await h.request('/api/kpi/commands','alice',{requestId:'legacy-denied-001',command:{type:'delete',ids:[101],expected:{101:1}}})).status,403);
 }finally{await h.close();}
});
test('KP1 HTTP: CSRF, foreign origin and client-supplied authority fail without writes',async()=>{
 const h=await harness();try{
  assert.equal((await h.request('/api/kpi-periods/commands','alice',save(),{'X-CSRF-Token':''})).status,403);
  assert.equal((await h.request('/api/kpi-periods/commands','alice',save(),{Origin:'https://evil.invalid'})).status,403);
  assert.equal((await h.request('/api/kpi-periods/commands','alice',{...save(),actorId:'admin'})).status,400);
  assert.equal((await h.service.detail('pm','cycle-a')).version,1);
 }finally{await h.close();}
});
test('KP1 HTTP: current transaction subject is checked for list, detail, history, write and outcome',async()=>{
 const h=await harness();try{
  const before=await h.request('/api/kpi-periods/commands','alice',save());assert.equal(before.status,200);
  h.rotate();
  for(const path of ['/api/kpi-periods','/api/kpi-periods/cycle-a','/api/kpi-periods/cycle-a/history','/api/kpi-periods/outcome/save-http-001']){
   assert.equal((await h.request(path)).status,403,path);
  }
  assert.equal((await h.request('/api/kpi-periods/commands','alice',save())).status,403);
 }finally{await h.close();}
});
test('KP1 HTTP: committed outcomes recover in maintenance but revoked membership denies replay',async()=>{
 const h=await harness();try{
  assert.equal((await h.request('/api/kpi-periods/commands','alice',save())).status,200);
  h.memory.setReadOnly(true);
  const outcome=await (await h.request('/api/kpi-periods/outcome/save-http-001')).json();
  assert.deepEqual(outcome,{status:'completed',result:{id:'cycle-a',version:2}});
  assert.equal((await h.request('/api/kpi-periods/commands','alice',save())).status,200);
  assert.equal((await h.request('/api/kpi-periods/commands','alice',{requestId:'submit-http-001',cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE',version:2}})).status,503);
  h.memory.updateAccess(a=>{a.teamMemberships=a.teamMemberships.filter(m=>m.memberId!=='alice');});
  assert.equal((await h.request('/api/kpi-periods/outcome/save-http-001')).status,403);
  assert.equal((await h.request('/api/kpi-periods/cycle-a/history')).status,403);
  assert.equal((await h.request('/api/kpi-periods/commands','alice',save())).status,403);
 }finally{await h.close();}
});
test('KP1 HTTP: strict filters, unknown paths and hidden detail are not successful empty pages',async()=>{
 const h=await harness();try{
  for(const query of ['limit=0','offset=-1','month=2026-13','limit=1&limit=2','actorId=admin']){
   assert.equal((await h.request('/api/kpi-periods?'+query)).status,400,query);
  }
  assert.equal((await h.request('/api/kpi-periods/cycle-a','bob')).status,403);
  assert.equal((await h.request('/api/kpi-periods/absent')).status,404);
  assert.equal((await h.request('/api/kpi-periods/cycle-a/history?unknown=x')).status,400);
 }finally{await h.close();}
});
test('KP1 HTTP: published history remains unchanged while an amendment is pending',async()=>{
 const h=await harness();try{
  const open=create('cycle-past');open.command.month='2026-09';
  const send=async(actor:string,input:unknown)=>{
   const response=await h.request('/api/kpi-periods/commands',actor,input);
   const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result;
  };
  await send('pm',open);
  const measurement=save();measurement.requestId='save-past-001';measurement.cycleId='cycle-past';
  await send('alice',measurement);
  await send('alice',{requestId:'submit-past-001',cycleId:'cycle-past',command:{type:'SUBMIT_KPI_CYCLE',version:2}});
  await send('pm',{requestId:'review-past-001',cycleId:'cycle-past',command:{type:'REVIEW_KPI_MEASUREMENT',version:3,kpiId:101,inputKey:'monthly',measurementRevision:1}});
  await send('pm',{requestId:'close-past-001',cycleId:'cycle-past',command:{type:'CLOSE_KPI_CYCLE',version:4}});
  const before=await (await h.request('/api/kpi-periods/cycle-past/history')).json();
  assert.equal(before.items[0].revision,1);assert.equal(before.items[0].scorecard.finalScore,0);
  const {type,version,...change}=measurement.command;void type;void version;
  change.observation.numerator='99';change.reason='Correction with evidence';
  await send('alice',{requestId:'amend-past-001',cycleId:'cycle-past',command:{type:'REQUEST_KPI_AMENDMENT',version:5,reason:'Source corrected',changes:[change]}});
  const detail=await (await h.request('/api/kpi-periods/cycle-past')).json();
  assert.equal(detail.pendingAmendment,true);assert.equal(detail.published.revision,1);assert.equal(detail.published.scorecard.finalScore,0);
  const after=await (await h.request('/api/kpi-periods/cycle-past/history')).json();
  assert.deepEqual(after.items,before.items);assert.doesNotMatch(JSON.stringify(after),/SECRET_MARKER|PRIVATE_SOURCE_KEY|googleSub|sourceContract/);
 }finally{await h.close();}
});
test('KP1 HTTP: missing or failed sidecar returns unavailable, never aggregate or fabricated empty data',async()=>{
 const absent=await harness(false);try{assert.equal((await absent.request('/api/kpi-periods')).status,503);}finally{await absent.close();}
 const h=await harness();try{
  h.fail();const response=await h.request('/api/kpi-periods');assert.equal(response.status,503);
  assert.doesNotMatch(await response.text(),/PRIVATE_BACKEND_ERROR|items/);
 }finally{await h.close();}
});
