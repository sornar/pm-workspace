import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {fixture,member} from './fixtures.ts';

// This fixture runs only in a separately created disposable cluster. Candidate,
// HTTP client and SQL observer share a process; this is not release evidence.
const scope='period-create-acceptance',at='2026-10-09T03:00:00Z';
const actorRows=[['manager-a','TEAM_A','TEAM_PM'],['alice','TEAM_A','TEAM_MEMBER'],
 ['carol','TEAM_A','TEAM_MEMBER'],['manager-b','TEAM_B','TEAM_PM']] as const;
type ScenarioRequest={method:'GET'|'POST';path:string;body?:unknown};
type Scenario=(adapter:{request:(actor:string,request:ScenarioRequest)=>Promise<unknown>;observe:()=>Promise<unknown>})=>Promise<{status:string;releaseEvidence:boolean}>;

test('synthetic scoped period creation over loopback with disposable PostgreSQL',async()=>{
 const db=await postgresFixture();
 try{
  await db.admin.query('update public.teams set is_active=false');
  await db.admin.query("insert into public.teams(team_id,team_name,sort_order,is_active) values('TEAM_A','Synthetic A',10,true),('TEAM_B','Synthetic B',20,true)");
  const state=fixture();state.members=actorRows.map(([id])=>({...member(id),email:id+'@example.invalid'}));
  const access=emptyAccessState();access.cutover={mode:'ENFORCED',version:1,updatedAt:at,updatedBy:'manager-a'};
  access.teamMemberships=actorRows.map(([id,teamId,role])=>({id:'tm-'+id,memberId:id,teamId,role,active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL'}));state.access=access;
  for(const [position,[id,teamId,role]] of actorRows.entries()){
   const actor=state.members[position];
   await db.admin.query('insert into pm_workspace.pm_members(scope,position,"id","name","email","googleSub","role","active","version","createdAt") values($1,$2,$3,$4,$5,$6,$7,true,1,$8)',
    [scope,position,id,actor.name,actor.email,actor.googleSub,actor.role,at]);
   await db.admin.query('insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values($1,$2,$3,$4,$5,true,1,$6,$6,$7)',
    [scope,'tm-'+id,id,teamId,role,at,'MANUAL']);
  }
  await db.admin.query('insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values($1,$2,1,$3,$4)',[scope,'ENFORCED',at,'manager-a']);
  await db.admin.query(`insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria)
   values(101,'Synthetic quality','alice','Synthetic A','TEAM_A','',10,0,'%','2026-01-01','2026-12-31','','{}',1,3,'{}'),
   (202,'Synthetic control','manager-b','Synthetic B','TEAM_B','',4,0,'items','2026-01-01','2026-12-31','','{}',2,3,'{}')`);
  const service=new KpiPeriodService(new PostgresKpiPeriodStore(db.pool,scope));
  await service.execute('manager-b',{requestId:'acceptance-control-create',command:{type:'CREATE_KPI_CYCLE',id:'acceptance-period-b',teamId:'TEAM_B',
   periodSchemeId:'control-monthly',month:'2026-10',manifest:[{kpiId:202,definitionVersion:1,title:'Synthetic control',unit:'items',
    aggregation:'SUM',direction:'HIGHER_IS_BETTER',target:'4',weightBps:10000,editorIds:['manager-b'],
    slots:[{inputKey:'monthly',required:true,sourceContract:'synthetic-control'}]}]}},at,'sub-manager-b');
  const cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'synthetic-create-scope-http-secret-over-thirty-two',googleClientId:''};
  const repository=new Repository(new MemoryStore(state)),kpis=new DemoKpiStore();
  const snapshotUrl=new URL('../tools/observer-local/src/synthetic-kpi-snapshot.mjs',import.meta.url).href;
  const {fingerprintSyntheticKpiStore}=await import(snapshotUrl) as {fingerprintSyntheticKpiStore:(store:DemoKpiStore)=>string};
  const cookiesUrl=new URL('../tools/observer-local/diagnostics/support/synthetic-response-cookies.mjs',import.meta.url).href;
  const {containsSetCookie}=await import(cookiesUrl) as {containsSetCookie:(headers:Headers)=>boolean};
  const handler=createApiHandler(cfg,repository,undefined,kpis,undefined,{log:()=>{}},{kpiPeriods:service});
  const server=createServer((req,res)=>{void handler(req,res);});
  try{
   await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
   cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
   const ids:Record<string,string>={manager:'manager-a',editor:'alice',peer:'carol',other:'manager-b'};
   const sessions=Object.fromEntries(state.members.map(value=>[value.id,issueSession(value,cfg.secret)]));
   let requests=0,observations=0;
   const adapter={
    async request(actor:string,input:ScenarioRequest){
     const session=sessions[ids[actor]];assert.ok(session);assert.ok(['GET','POST'].includes(input.method));assert.match(input.path,/^\/api\//);
     const headers:Record<string,string>={Origin:cfg.origin,Cookie:'pm_session='+session.token};
     if(input.method==='POST'){headers['Content-Type']='application/json';headers['X-CSRF-Token']=session.claims.csrf;}
     requests++;
     const response=await fetch(cfg.origin+input.path,{method:input.method,headers,signal:AbortSignal.timeout(10000),
      ...(input.body===undefined?{}:{body:JSON.stringify(input.body)})});
     return {status:response.status,body:await response.json(),headers:[...response.headers.entries()],
      sessionIssued:containsSetCookie(response.headers)};
    },
    async observe(){
     observations++;
     const cycles=await db.admin.query('select scope,id,team_id,period_scheme_id,month,version,body from pm_workspace.kpi_period_cycles order by scope,id');
     const receipts=await db.admin.query('select scope,actor_id,request_id,body from pm_workspace.kpi_period_receipts order by scope,actor_id,request_id');
     const audit=await db.admin.query('select scope,actor_id,request_id,cycle_id,body from pm_workspace.kpi_period_audit order by created_at,actor_id,request_id');
     const measurements=await db.admin.query('select scope,cycle_id,kpi_id,input_key,revision,body from pm_workspace.kpi_period_measurements order by scope,cycle_id,kpi_id,input_key,revision');
     const publications=await db.admin.query('select scope,cycle_id,revision,body from pm_workspace.kpi_period_publications order by scope,cycle_id,revision');
     const ledger:{cycles:Record<string,unknown>;receipts:Record<string,unknown>;audit:unknown[];measurements:unknown[];publications:unknown[]}={cycles:{},receipts:{},audit:[],measurements:[],publications:[]};
     for(const row of cycles.rows){assert.equal(row.scope,scope);assert.equal(row.body.id,row.id);assert.equal(row.body.scope,row.scope);assert.equal(row.body.teamId,row.team_id);assert.equal(row.body.periodSchemeId,row.period_scheme_id);assert.equal(row.body.period.month,row.month);assert.equal(row.body.version,row.version);assert.equal(Object.hasOwn(ledger.cycles,row.id),false);ledger.cycles[row.id]=row.body;}
     for(const row of receipts.rows){assert.equal(row.scope,scope);const key=JSON.stringify([row.actor_id,row.request_id]);assert.equal(Object.hasOwn(ledger.receipts,key),false);ledger.receipts[key]=row.body;}
     for(const row of audit.rows){assert.equal(row.scope,scope);assert.equal(row.body.scope,row.scope);assert.equal(row.body.actorId,row.actor_id);assert.equal(row.body.requestId,row.request_id);assert.equal(row.body.cycleId,row.cycle_id);ledger.audit.push(row.body);}
     for(const row of measurements.rows){assert.equal(row.scope,scope);assert.equal(row.body.kpiId,Number(row.kpi_id));assert.equal(row.body.observation.inputKey,row.input_key);assert.equal(row.body.revision,row.revision);ledger.measurements.push({cycleId:row.cycle_id,row:row.body});}
     for(const row of publications.rows){assert.equal(row.scope,scope);assert.equal(row.body.revision,row.revision);ledger.publications.push({cycleId:row.cycle_id,row:row.body});}
     const teams=(await db.admin.query('select * from public.teams order by team_id')).rows;
     const legacy=(await db.admin.query('select * from public.kpis order by id')).rows;
     const members=(await db.admin.query('select * from pm_workspace.pm_members order by scope,position,"id"')).rows;
     const memberships=(await db.admin.query('select * from pm_workspace.pm_team_memberships order by scope,id')).rows;
     const roles=(await db.admin.query('select * from pm_workspace.pm_workspace_roles order by scope,id')).rows;
     const cutovers=(await db.admin.query('select * from pm_workspace.pm_access_cutover order by scope')).rows;
     await kpis.list(1,0);const workspace=await repository.read(),workspaceAccess=workspace.access!;
     const cutover=cutovers.filter(row=>row.scope===scope);assert.equal(cutover.length,1);
     const authority={workspaceMode:workspaceAccess.cutover!.mode,periodMode:cutover[0].mode,
      activeTeamIds:teams.filter(row=>row.is_active).map(row=>row.team_id).sort(),actors:actorRows.map(([id,teamId])=>{
       const wm=workspaceAccess.teamMemberships.filter(row=>row.memberId===id&&row.teamId===teamId),pm=memberships.filter(row=>row.scope===scope&&row.member_id===id&&row.team_id===teamId);
       assert.equal(wm.length,1);assert.equal(pm.length,1);
       return {id,teamId,workspaceActive:workspace.members.some(row=>row.id===id&&row.active),periodActive:members.some(row=>row.scope===scope&&row.id===id&&row.active),
        workspaceAdmin:workspaceAccess.workspaceRoles.some(row=>row.memberId===id&&row.role==='WORKSPACE_ADMIN'),periodAdmin:roles.some(row=>row.scope===scope&&row.member_id===id&&row.role==='WORKSPACE_ADMIN'),
        workspaceTeamRole:wm[0].role,periodTeamRole:pm[0].role,workspaceTeamActive:wm[0].active,periodTeamActive:pm[0].active};
      })};
     const auxiliaryFingerprint=createHash('sha256').update(JSON.stringify({teams,legacy,members,memberships,roles,cutovers,workspace,classicKpi:fingerprintSyntheticKpiStore(kpis)})).digest('hex');
     return {ledger,authority,auxiliaryFingerprint};
    }
   };
   const scenarioUrl=new URL('../tools/observer-local/tests/acceptance/period-create-scope.mjs',import.meta.url).href;
   const {runPeriodCreateScopeDiagnostic}=await import(scenarioUrl) as {runPeriodCreateScopeDiagnostic:Scenario};
   const errors:unknown[]=[],observed={request:async(actor:string,input:ScenarioRequest)=>{try{return await adapter.request(actor,input);}catch(error){errors.push(error);throw error;}},
    observe:async()=>{try{return await adapter.observe();}catch(error){errors.push(error);throw error;}}};
   const outcome=await runPeriodCreateScopeDiagnostic(observed);if(errors.length)throw errors[0];
   assert.deepEqual(outcome,{scenario:'PERIOD01-CREATE-SCOPE-01',status:'PASS_DIAGNOSTIC',releaseEvidence:false},
    `Synthetic diagnostic stopped after ${requests} requests and ${observations} observations.`);
   assert.equal(requests,20);assert.equal(observations,21);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
 }finally{await db.close();}
});
