import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {Pool} from 'pg';
import {postgresFixture} from './support/postgres-fixture.ts';
import {envelope,fixture,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {parseEnvelope} from '../src/domain/validation.ts';
import {applyCommand,commandHash} from '../src/domain/engine.ts';
import {PostgresStateStore,readPmState,writePmAudit,writePmState} from '../server/postgres-state.ts';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {Repository} from '../server/store.ts';
import {PostgresWriteCutover} from '../server/write-cutover.ts';
import {PostgresBauStore} from '../server/bau-postgres.ts';
import {BauService} from '../server/bau-service.ts';
import type {State} from '../src/domain/model.ts';

const scope='test-bau',now='2026-10-20T03:00:00Z';
function seed():State{
 const state=materializeCurrent(fixture());
 state.access={workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
  teamMemberships:[{id:'tm-alice',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,
    version:1,source:'MANUAL',createdAt:NOW,updatedAt:NOW}],
  projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 return state;
}
const template=()=>({id:'weekly-maintenance',teamId:'MASTER_ORDER_ALLOCATION',ownerId:'alice',task:{
 title:'Weekly master-data maintenance',description:'Test only',workstream:'MASTER_DATA',projectId:'',
 ownerId:'alice',priority:'NORMAL' as const,estimatedHours:2,requiresReview:false},
 rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},
 dueRule:{kind:'CALENDAR_DAYS',offset:4}});
const window={start:'2026-10-12',endExclusive:'2026-11-01'};

test('Workspace and BAU cutover: native receipts, guarded writes and fenced rollback',async()=>{
 const f=await postgresFixture(), state=seed();
 state.access!.teamMemberships[0].role='TEAM_PM';
 const roles:string[]=[], pools:Pool[]=[], servers:Server[]=[];
 const secret='local-only-workspace-bau-fixture-session-secret';
 const localUrl='postgresql://fixture:fixture@fixture.supabase.co/postgres';
 async function login(group:'pm_kpi_server'|'pm_workspace_writer'|'pm_cutover_ingress'){
  const name='pm_cutover_test_'+randomBytes(6).toString('hex'),password=randomBytes(24).toString('hex');
  await f.admin.query(`create role ${name} login password '${password}' nosuperuser nocreatedb nocreaterole inherit nobypassrls`);
  roles.push(name);
  await f.admin.query(`grant ${group} to ${name}`);
  const url=new URL(f.adminUrl);url.username=name;url.password=password;
  const pool=new Pool({connectionString:url.href,ssl:false,max:1});pools.push(pool);
  return {name,pool};
 }
 async function surface(writer:Pool,cutover?:PostgresWriteCutover){
  const store=new PostgresStateStore(localUrl,scope,writer,cutover);
  const bau=new BauService(store.bauStore(),secret);
  const cfg={mode:'google' as const,origin:'http://127.0.0.1',secret,googleClientId:'synthetic'};
  const handler=createApiHandler(cfg,new Repository(store),undefined,undefined,undefined,{log:()=>{}},{recurringBau:bau});
  const server=createServer((req,res)=>{
   if(req.headers['x-fixture-drop-ack']==='1')res.end=(()=>{res.destroy();return res;}) as typeof res.end;
   void handler(req,res);
  });servers.push(server);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const request=(path:string,payload?:unknown,member=state.members[0],dropAck=false)=>{
   const session=issueSession(member,secret);
   return fetch(cfg.origin+path,{method:payload===undefined?'GET':'POST',signal:AbortSignal.timeout(5000),
    headers:{Cookie:'pm_session='+session.token,Origin:cfg.origin,'Content-Type':'application/json','X-CSRF-Token':session.claims.csrf,
     ...(dropAck?{'X-Fixture-Drop-Ack':'1'}:{})},
    ...(payload===undefined?{}:{body:JSON.stringify(payload)})});
  };
  return {bau,request};
 }
 const workspaceCommand=(id:string,title:string)=>envelope({type:'CREATE_TASK',fields:{title,workstream:'MASTER_DATA',workType:'BAU',estimatedHours:2}},id);
 async function held(response:Response){
  assert.equal(response.status,503);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(await response.text(),'');
 }
 async function notCommitted(response:Response){
  assert.equal(response.status,409);
  const {error}=await response.json();
  assert.equal(error.code,'WRITE_CUTOVER_REJECTED');assert.equal(error.outcome,'not_committed');
  assert.equal(error.details,undefined);
 }
 const derived=(day:string)=>'bau_'+createHash('sha256').update(JSON.stringify(['weekly-maintenance',day])).digest('hex').slice(0,38);
 const bauState=(requestId:string)=>({requestId,command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:'weekly-maintenance',version:99,status:'PAUSED'}});
 const cutoff=()=>f.admin.query('select pm_cutover.close_generation()');
 try{
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'isolated write cutover')",[scope]);
  const empty={...structuredClone(state),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
  await f.admin.query('begin');await writePmState(f.admin,scope,empty,state);await f.admin.query('commit');
  const currentWorkspace=await login('pm_workspace_writer'), currentIngress=await login('pm_cutover_ingress');
  const fallbackWorkspace=await login('pm_workspace_writer'),fallbackKpi=await login('pm_kpi_server'),fallbackIngress=await login('pm_cutover_ingress');
  const before=await surface(currentWorkspace.pool);
  const legacy=workspaceCommand('workspace-cutover-legacy','Legacy Workspace task');
  const historical=await before.request('/api/commands',legacy);
  assert.equal(historical.status,200);const historicalBody=await historical.json();
  await before.bau.saveSchedule('pm','bau-cutover-legacy',template(),now);
  const oldPrefixed=workspaceCommand('bau_'+'a'.repeat(38),'Historical Workspace with a prefixed request');
  const knownLegacyPrefix=await before.request('/api/commands',oldPrefixed);
  assert.equal(knownLegacyPrefix.status,200);const legacyPrefixBody=await knownLegacyPrefix.json();
  const collision=workspaceCommand(derived('2026-10-26'),'Legacy Workspace task with a colliding request');
  assert.equal((await before.request('/api/commands',collision,state.members[1])).status,200);
  await writePmAudit(f.admin,scope,Array.from({length:101},()=>({id:'evt_'+randomUUID(),actorId:'pm',action:'LOGIN_SUCCESS',entityId:'pm',
   detail:'synthetic history window',createdAt:NOW,requestId:'',requestHash:'',result:{id:'pm',version:1},changes:{}})));
  assert.equal((await readPmState(f.admin,scope)).activity.some(event=>event.requestId===collision.requestId||event.requestId===oldPrefixed.requestId),false);

  await cutoff();
  const rolesToRegister=[
   [new URL(f.runtimeUrl).username,'kpi','synthetic-current'],[currentWorkspace.name,'workspace','synthetic-current'],[currentIngress.name,'ingress','synthetic-current'],
   [fallbackKpi.name,'kpi','synthetic-fallback'],[fallbackWorkspace.name,'workspace','synthetic-fallback'],[fallbackIngress.name,'ingress','synthetic-fallback']
  ];
  for(const [name,store,deployment] of rolesToRegister)await f.admin.query('select pm_cutover.register_writer($1,$2,$3,$4)',[name,store,scope,deployment]);
  const control=new PostgresWriteCutover(currentIngress.pool,currentWorkspace.pool,scope);
  const candidate=await surface(currentWorkspace.pool,control);
  await held(await candidate.request('/api/commands',workspaceCommand('workspace-during-cutoff','Must stay held')));
  assert.deepEqual(await (await candidate.request('/api/commands',legacy)).json(),historicalBody);
  const legacyBau=await candidate.request('/api/recurring-bau/outcome/bau-cutover-legacy');
  assert.equal(legacyBau.status,200);await legacyBau.arrayBuffer();
  for(const lane of ['classic','period','workspace','bau'])await f.admin.query("select pm_cutover.resolve_inherited_hold('*',$1,'synthetic prior cohort was verified')",[lane]);
  await f.admin.query("select pm_cutover.reopen('synthetic-current',$1)",[scope]);
  assert.deepEqual(await (await candidate.request('/api/commands',oldPrefixed)).json(),legacyPrefixBody);
  await held(await candidate.request('/api/commands',workspaceCommand('bau_'+'b'.repeat(38),'Reserved namespace must stay empty')));

  const create=workspaceCommand('workspace-cutover-current','Guarded Workspace task');
  const submitted=await candidate.request('/api/commands',create);
  assert.equal(submitted.status,200);const result=await submitted.json();
  assert.deepEqual(await (await candidate.request('/api/commands',create)).json(),result);
  const different={...create,command:workspaceCommand('same-input','Conflicting Workspace task').command};
  assert.equal((await candidate.request('/api/commands',different)).status,409);
  const stale=envelope({type:'UPDATE_TASK',id:result.result.id,version:10,patch:{title:'Must remain rejected'}},'workspace-cutover-stale');
  assert.equal((await candidate.request('/api/commands',stale)).status,409);
  assert.equal((await f.admin.query("select status from pm_cutover.admission where lane='workspace' and request=$1",[stale.requestId])).rows[0].status,'rejected');

  await candidate.bau.setStatus('pm','bau-cutover-active','weekly-maintenance',1,'ACTIVE',now);
  const preview=await candidate.bau.preview('alice','weekly-maintenance',window,now);
  const ba={requestId:'bau-cutover-confirm',scheduleId:'weekly-maintenance',expectedVersion:2,previewToken:preview.token,selected:['2026-10-19']};
  const generated=await candidate.bau.confirm('alice',ba,now);
  assert.deepEqual(await candidate.bau.confirm('alice',ba,now),generated);
  const stored=await readPmState(f.admin,scope);
  assert.equal(stored.tasks.filter(task=>task.title==='Guarded Workspace task').length,1);
  assert.equal(stored.tasks.filter(task=>task.title==='Weekly master-data maintenance').length,1);
  assert.deepEqual((await f.admin.query("select lane,request,status from pm_cutover.admission where status='committed' order by lane,request")).rows,[
   {lane:'bau',request:'bau-cutover-active',status:'committed'},
   {lane:'bau',request:ba.requestId,status:'committed'},
   {lane:'workspace',request:create.requestId,status:'committed'},
  ]);
  console.log('fixture-checkpoint recovery-and-namespace');
  await held(await candidate.request('/api/commands',workspaceCommand(derived('2026-10-19'),'Never replay a BAU inner receipt as Workspace'),state.members[1]));
  const collisionAt='2026-11-02T03:00:00Z',collisionPreview=await candidate.bau.preview('alice','weekly-maintenance',window,collisionAt);
  const managerConfirm={...ba,requestId:'bau-inner-collision',previewToken:collisionPreview.token,selected:['2026-10-26'],
   catchUpReason:'A synthetic late occurrence needs Team PM authority'};
  await assert.rejects(candidate.bau.forSession('alice',state.members[1].googleSub).confirm('alice',managerConfirm,collisionAt),
   {code:'IDEMPOTENCY_CONFLICT'});
  await notCommitted(await candidate.request('/api/recurring-bau/outcome/'+managerConfirm.requestId,undefined,state.members[1]));
  assert.equal((await f.admin.query("select count(*)::int as count from pm_workspace.bau_occurrences where scope=$1 and original_recurrence_id='2026-10-26'",[scope])).rows[0].count,0);

  console.log('fixture-checkpoint recovery-durable-rejection');
  const revokedBau=bauState('bau-recovery-revoked-manager');
  await assert.rejects(async()=>{const response=await candidate.request('/api/recurring-bau/commands',revokedBau,state.members[1],true);await response.text();});
  await notCommitted(await candidate.request('/api/recurring-bau/outcome/'+revokedBau.requestId,undefined,state.members[1]));
  const demote=envelope({type:'SET_MEMBER_TEAM_ROLE',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',expectedVersion:1,role:'TEAM_MEMBER',active:true},'recovery-demote-manager');
  assert.equal((await candidate.request('/api/commands',demote)).status,200);
  await held(await candidate.request('/api/recurring-bau/outcome/'+managerConfirm.requestId,undefined,state.members[1]));
  await assert.rejects(candidate.bau.forSession('alice',state.members[1].googleSub).confirm('alice',managerConfirm,collisionAt),
   {code:'WRITE_CUTOVER_HELD'});
  const revoked=await candidate.request('/api/recurring-bau/outcome/'+revokedBau.requestId,undefined,state.members[1]);
  assert.ok(revoked.status>=400);assert.doesNotMatch(await revoked.text(),/WRITE_CUTOVER_REJECTED/);
  const forbidden={...demote,requestId:'workspace-recovery-permission-denied',command:{...demote.command,expectedVersion:2}};
  assert.equal((await candidate.request('/api/commands',forbidden,state.members[1])).status,403);
  assert.deepEqual((await f.admin.query('select status,recovery_principal_hash from pm_cutover.admission where scope=$1 and request=$2',
   [scope,forbidden.requestId])).rows,[{status:'rejected',recovery_principal_hash:null}]);
  await held(await candidate.request('/api/commands',forbidden,state.members[1]));

  const lostBau=bauState('bau-recovery-lost-ack');
  await assert.rejects(async()=>{const response=await candidate.request('/api/recurring-bau/commands',lostBau,state.members[0],true);await response.text();});
  await notCommitted(await candidate.request('/api/recurring-bau/outcome/'+lostBau.requestId));
  await notCommitted(await candidate.request('/api/recurring-bau/commands',lostBau));
  const wrongBau=await candidate.request('/api/recurring-bau/commands',{...lostBau,command:{...lostBau.command,version:98}});
  assert.ok(wrongBau.status>=400);assert.doesNotMatch(await wrongBau.text(),/WRITE_CUTOVER_REJECTED/);

  const lostWorkspace={...stale,requestId:'workspace-recovery-lost-ack'};
  await assert.rejects(async()=>{const response=await candidate.request('/api/commands',lostWorkspace,state.members[0],true);await response.text();});
  await notCommitted(await candidate.request('/api/commands',lostWorkspace));
  const wrongWorkspace=await candidate.request('/api/commands',{...lostWorkspace,command:{...lostWorkspace.command,version:9}});
  assert.ok(wrongWorkspace.status>=400);assert.doesNotMatch(await wrongWorkspace.text(),/WRITE_CUTOVER_REJECTED/);
  const wrongSubject=await candidate.request('/api/commands',lostWorkspace,{...state.members[0],googleSub:'revoked-test-subject'});
  assert.ok(wrongSubject.status>=400);assert.doesNotMatch(await wrongSubject.text(),/WRITE_CUTOVER_REJECTED/);

  const oldRejection={...stale,requestId:'workspace-recovery-markerless'};
  const oldIntent={lane:'workspace' as const,actorId:'pm',requestId:oldRejection.requestId,digest:commandHash(parseEnvelope(oldRejection).command)};
  assert.equal(await control.reserve(oldIntent),'reserved');await control.reject(oldIntent);
  await held(await candidate.request('/api/commands',oldRejection));
  await assert.rejects(currentWorkspace.pool.query('update pm_workspace.pm_tasks set title=title where scope=$1',[scope]),{code:'55000'});
   // Include referencing fixture tables so PostgreSQL reaches the cutover trigger.
   await assert.rejects(f.admin.query('truncate pm_workspace.pm_webhook_outbox cascade'),{code:'55000'});

  const pending=workspaceCommand('workspace-cutover-unknown','Unknown Workspace task');
  const intent={lane:'workspace' as const,actorId:'pm',requestId:pending.requestId,digest:commandHash(parseEnvelope(pending).command)};
  assert.equal(await control.reserve(intent),'reserved');
  // Inject a failure after the native receipt trigger has marked the admission.
  // An independent read must still see neither the receipt nor its effects.
  await f.admin.query(`
   create function pm_workspace.fixture_fail_after_receipt() returns trigger
   language plpgsql security definer set search_path=pg_catalog as $$
   begin
    if exists(select from pm_cutover.admission
      where scope=new.scope and lane='workspace' and actor='pm'
        and request=new.request_id and digest=new.request_hash and status='committed'
        and claim_xid=pg_current_xact_id_if_assigned()) then
      raise exception using errcode='PZ001',message='synthetic failure after receipt';
    end if;
    raise exception using errcode='PZ002',message='fixture never reached the receipt';
   end; $$;
   create trigger fixture_fail_after_receipt before insert on pm_workspace.pm_event_requests
   for each row when(new.request_id='workspace-cutover-unknown')
   execute function pm_workspace.fixture_fail_after_receipt();
  `);
  const repository=new Repository(new PostgresStateStore(localUrl,scope,currentWorkspace.pool,control));
  await assert.rejects(repository.transact(s=>applyCommand(s,'pm',pending),intent),{code:'PZ001'});
  assert.equal((await f.admin.query("select count(*)::int as count from pm_workspace.request_receipts where scope=$1 and request_id=$2",[scope,pending.requestId])).rows[0].count,0);
  assert.equal((await readPmState(f.admin,scope)).tasks.some(task=>task.title==='Unknown Workspace task'),false);
  await held(await candidate.request('/api/commands',pending));
  await cutoff();
  await f.admin.query("select pm_cutover.reopen('synthetic-fallback',$1)",[scope]);
  const rolledBack=await surface(fallbackWorkspace.pool,new PostgresWriteCutover(fallbackIngress.pool,fallbackWorkspace.pool,scope));
  console.log('fixture-checkpoint recovery-on-fallback');
  await held(await rolledBack.request('/api/commands',pending));
  await held(await rolledBack.request('/api/commands',{...pending,requestId:'workspace-cutover-rekeyed'}));
  assert.deepEqual(await (await rolledBack.request('/api/commands',create)).json(),result);
  await notCommitted(await rolledBack.request('/api/commands',lostWorkspace));
  await notCommitted(await rolledBack.request('/api/recurring-bau/outcome/'+lostBau.requestId));
  await held(await rolledBack.request('/api/commands',oldRejection));
  await held(await candidate.request('/api/commands',lostWorkspace));
  assert.deepEqual(await (await rolledBack.request('/api/commands',oldPrefixed)).json(),legacyPrefixBody);
  assert.deepEqual(await rolledBack.bau.confirm('alice',ba,now),generated);
  assert.equal((await rolledBack.request('/api/recurring-bau/outcome/'+ba.requestId,undefined,{...state.members[1],googleSub:'revoked-session'})).status,403);
  const schedule=await rolledBack.bau.setStatus('pm','bau-cutover-fallback','weekly-maintenance',2,'PAUSED',now);
  assert.deepEqual(schedule,{id:'weekly-maintenance',version:3});
  assert.equal((await f.admin.query('select body->>\'status\' as status from pm_workspace.bau_schedules where scope=$1 and id=$2',[scope,schedule.id])).rows[0].status,'PAUSED');
  await assert.rejects(candidate.bau.setStatus('pm','bau-cutover-retired','weekly-maintenance',3,'ACTIVE',now),{code:'WRITE_CUTOVER_HELD'});
  assert.equal((await f.admin.query("select status from pm_cutover.admission where lane='workspace' and request=$1",[pending.requestId])).rows[0].status,'quarantined');
 }finally{
  await Promise.all(servers.map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));
  await Promise.all(pools.map(pool=>pool.end()));
  try{for(const role of roles)await f.admin.query(`drop role ${role}`);}finally{await f.close();}
 }
});
test('BA1 SQL: sidecars private; two request IDs and restart map one Task, legacy writer preserves mapping',async()=>{
 const f=await postgresFixture();
 try{
  const check=await f.admin.query("select has_table_privilege('anon','pm_workspace.bau_schedules','SELECT') as anon_read,has_table_privilege('authenticated','pm_workspace.bau_occurrences','INSERT') as auth_write");
  assert.deepEqual(check.rows[0],{anon_read:false,auth_write:false});
  await f.admin.query('grant pm_workspace_writer to '+new URL(f.runtimeUrl).username);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic bau fixture')",[scope]);
  const client=await f.pool.connect();
  try{
   const start=seed(),empty={...structuredClone(start),members:[],tasks:[],links:[],updates:[],
    activity:[],projects:[],current:[],access:undefined};
   await client.query('begin');await writePmState(client,scope,empty,start);await client.query('commit');
  }finally{client.release();}
  const s=new BauService(new PostgresBauStore(f.pool,scope),'local-only-bau-signature-secret-long');
  await s.saveSchedule('pm','bau-pg-create-01',template(),now);
  await s.setStatus('pm','bau-pg-active-01','weekly-maintenance',1,'ACTIVE',now);
  const preview=await s.preview('alice','weekly-maintenance',window,now);
  const input=(rid:string)=>({requestId:rid,scheduleId:'weekly-maintenance',expectedVersion:2,previewToken:preview.token,selected:['2026-10-19']});
  const results=await Promise.all([s.confirm('alice',input('bau-pg-confirm-a1'),now),s.confirm('alice',input('bau-pg-confirm-b1'),now)]);
  assert.equal(results[0][0].taskId,results[1][0].taskId);
  const second=new BauService(new PostgresBauStore(f.pool,scope),'local-only-bau-signature-secret-long');
  assert.deepEqual(await second.confirm('alice',input('bau-pg-confirm-a1'),now),results[0]);
  const state=await readPmState(f.admin,scope);
  assert.equal(state.tasks.filter(x=>x.title==='Weekly master-data maintenance').length,1);
  assert.equal(state.tasks.find(x=>x.id===results[0][0].taskId)?.dueDate,'2026-10-23');
  const rows=await f.admin.query('select count(*)::int as count from pm_workspace.bau_occurrences where scope=$1',[scope]);
  assert.equal(rows.rows[0].count,1);
  const docs=await f.admin.query('select count(*)::int as count from pm_workspace.bau_schedule_versions where scope=$1',[scope]);
  assert.equal(docs.rows[0].count,2);
  await f.admin.query('update pm_workspace.pm_tasks set "title"=$3 where scope=$1 and id=$2',[scope,results[0][0].taskId,'Edited outside BA1']);
  assert.equal((await second.confirm('alice',input('bau-pg-confirm-b1'),now))[0].taskId,results[0][0].taskId);
  await f.admin.query('update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id=$2',[scope,'alice']);
  await assert.rejects(second.confirm('alice',input('bau-pg-confirm-a1'),now),/FORBIDDEN/);
 }finally{await f.close();}
});
test('BA1 SQL: This, Future and Skip persist across service restart with immutable versions',async()=>{
 const f=await postgresFixture();
 try{
  await f.admin.query('grant pm_workspace_writer to '+new URL(f.runtimeUrl).username);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic bau exceptions')",[scope]);
  const start=seed(),empty={...structuredClone(start),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
  await f.admin.query('begin');await writePmState(f.admin,scope,empty,start);await f.admin.query('commit');
  const service=()=>new BauService(new PostgresBauStore(f.pool,scope),'local-only-bau-signature-secret-long');
  const s=service();await s.saveSchedule('pm','bau-pg-ex-create',template(),now);
  await s.setStatus('pm','bau-pg-ex-active','weekly-maintenance',1,'ACTIVE',now);
  await s.overrideThis('pm','bau-pg-ex-this','weekly-maintenance',2,'2026-10-19',
   {startDate:'2026-10-20',dueDate:'2026-10-24'},'One cycle moved',now);
  await service().skipOccurrence('pm','bau-pg-ex-skip','weekly-maintenance',3,'2026-10-12','Waived old cycle',now);
  await service().changeFuture('pm','bau-pg-ex-future','weekly-maintenance',4,'2026-10-26',
   {rule:{kind:'WEEKLY',anchor:'2026-10-27',interval:1,weekdays:[2]},dueRule:{kind:'CALENDAR_DAYS',offset:0}},'Tuesday future',now);
  const restarted=service(),page=await restarted.preview('pm','weekly-maintenance',window,now);
  assert.deepEqual(page.items.map(x=>[x.originalRecurrenceId,x.startDate,x.dueDate,x.status]),[
   ['2026-10-12','2026-10-12','2026-10-16','SKIPPED'],['2026-10-19','2026-10-20','2026-10-24','ELIGIBLE'],
   ['2026-10-27','2026-10-27','2026-10-27','FUTURE']]);
  const input={requestId:'bau-pg-ex-confirm',scheduleId:'weekly-maintenance',expectedVersion:5,previewToken:page.token,selected:['2026-10-19']};
  const result=await restarted.confirm('pm',input,now);
  assert.deepEqual(await service().confirm('pm',input,now),result);
  const task=(await readPmState(f.admin,scope)).tasks.find(t=>t.id===result[0].taskId)!;
  assert.equal(task.plannedStartDate,'2026-10-20');assert.equal(task.dueDate,'2026-10-24');
  const versions=await f.admin.query('select count(*)::int as n from pm_workspace.bau_schedule_versions where scope=$1',[scope]);
  assert.equal(versions.rows[0].n,5);
  const history=await f.admin.query('select version,body from pm_workspace.bau_schedule_versions where scope=$1 and schedule_id=$2 order by version',[scope,'weekly-maintenance']);
  const thisVersion=history.rows.find(row=>row.version===3)!.body;
  const skipVersion=history.rows.find(row=>row.version===4)!.body;
  assert.equal(thisVersion.occurrenceOverrides['2026-10-19'].dueDate,'2026-10-24');
  assert.equal(thisVersion.occurrenceOverrides['2026-10-12'],undefined,'Later Skip must not rewrite the This version');
  assert.equal(skipVersion.occurrenceOverrides['2026-10-12'].skipped,true);
  assert.equal(history.rows[4].body.occurrenceOverrides['2026-10-19'].reason,'One cycle moved');
  await assert.rejects(service().skipOccurrence('pm','bau-pg-ex-late-skip','weekly-maintenance',5,'2026-10-19','Already generated',now),/CONFLICT|generated/i);
  await f.admin.query("update pm_workspace.bau_schedules set body=body-'occurrenceOverrides' where scope=$1 and id=$2",[scope,'weekly-maintenance']);
  await assert.rejects(service().preview('pm','weekly-maintenance',window,now),/STATE_DATA/);
 }finally{await f.close();}
});
test('BA1 SQL: maintenance blocks new writes but preserves scoped Preview and completed request recovery',async()=>{
 const f=await postgresFixture();
 try{
  await f.admin.query('grant pm_workspace_writer to '+new URL(f.runtimeUrl).username);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic bau maintenance')",[scope]);
  const start=seed(),empty={...structuredClone(start),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
  await f.admin.query('begin');await writePmState(f.admin,scope,empty,start);await f.admin.query('commit');
  const service=new BauService(new PostgresBauStore(f.pool,scope),'local-only-bau-signature-secret-long');
  await service.saveSchedule('pm','bau-pg-gate-create',template(),now);
  await service.setStatus('pm','bau-pg-gate-active','weekly-maintenance',1,'ACTIVE',now);
  const preview=await service.preview('alice','weekly-maintenance',window,now);
  const input={requestId:'bau-pg-gate-confirm',scheduleId:'weekly-maintenance',expectedVersion:2,previewToken:preview.token,selected:['2026-10-19']};
  const result=await service.confirm('alice',input,now);
  await f.admin.query("update pm_workspace.kpi_documents set body=jsonb_set(body,'{readOnly}','true') where kind='system' and id='writes'");
  assert.deepEqual(await service.confirm('alice',input,now),result,'Committed receipt recovery is read-only and must stay available');
  assert.equal((await service.preview('alice','weekly-maintenance',window,now)).items.length,3);
  const versionBefore=await f.admin.query('select version from pm_workspace.bau_schedules where scope=$1 and id=$2',[scope,'weekly-maintenance']);
  await assert.rejects(service.overrideThis('pm','bau-pg-gate-blocked','weekly-maintenance',2,'2026-10-26',
   {title:'Must not persist while read-only'},'Maintenance is active',now),/READ_ONLY/);
  const versionAfter=await f.admin.query('select version from pm_workspace.bau_schedules where scope=$1 and id=$2',[scope,'weekly-maintenance']);
  assert.deepEqual(versionAfter.rows,versionBefore.rows);
  await f.admin.query("delete from pm_workspace.kpi_documents where kind='system' and id='writes'");
  await assert.rejects(service.setStatus('pm','bau-pg-gate-missing','weekly-maintenance',2,'PAUSED',now),/READ_ONLY/);
 }finally{await f.close();}
});

test('BA1 SQL: retained and cancelled override history stays immutable and reads obey current scope after restart',async()=>{
 const f=await postgresFixture();
 try{
  await f.admin.query('grant pm_workspace_writer to '+new URL(f.runtimeUrl).username);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic bau retained history')",[scope]);
  const start=seed(),empty={...structuredClone(start),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
  await f.admin.query('begin');await writePmState(f.admin,scope,empty,start);await f.admin.query('commit');
  const create=()=>new BauService(new PostgresBauStore(f.pool,scope),'local-only-bau-signature-secret-long');
  const s=create();await s.saveSchedule('pm','history-pg-create',template(),now);
  await s.setStatus('pm','history-pg-active','weekly-maintenance',1,'ACTIVE',now);
  await s.overrideThis('pm','history-pg-this','weekly-maintenance',2,'2026-10-19',{startDate:'2026-10-20',dueDate:'2026-10-24'},'Retain original',now);
  await s.skipOccurrence('pm','history-pg-skip','weekly-maintenance',3,'2026-10-26','Cancel this exception',now);
  await s.changeFuture('pm','history-pg-future','weekly-maintenance',4,'2026-10-19',{
   rule:{kind:'WEEKLY',anchor:'2026-10-27',interval:1,weekdays:[2],count:1},
   overrideDecisions:{'2026-10-19':'RETAIN','2026-10-26':'CANCEL'}},'Reviewed exact impacts',now);
  const restarted=create(),history=await restarted.history('pm','weekly-maintenance',{limit:2,offset:1},now);
  assert.equal(history.total,5);assert.deepEqual(history.items.map(row=>row.version),[4,3]);
  assert.equal(history.items[0].overrides.find(row=>row.originalRecurrenceId==='2026-10-26')?.skipped,true);
  const current=await restarted.detail('pm','weekly-maintenance',now);
  assert.equal(current.definition?.rule.anchor,'2026-10-27');
  assert.equal(current.overrides.some(row=>row.originalRecurrenceId==='2026-10-26'),false);
  const preview=await restarted.preview('pm','weekly-maintenance',window,now,{limit:2,after:'2026-10-12'});
  assert.deepEqual(preview.items.map(row=>row.originalRecurrenceId),['2026-10-19','2026-10-27']);
  const generated=await restarted.confirm('pm',{requestId:'history-pg-confirm',scheduleId:'weekly-maintenance',expectedVersion:5,
   previewToken:preview.token,selected:['2026-10-19']},now);
  assert.equal((await readPmState(f.admin,scope)).tasks.find(row=>row.id===generated[0].taskId)?.plannedStartDate,'2026-10-20');
  assert.equal((await restarted.editorContext('pm','MASTER_ORDER_ALLOCATION',now)).projects.length,0);
  await f.admin.query('update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id=$2',[scope,'alice']);
  await assert.rejects(create().history('alice','weekly-maintenance',{},now),{code:'FORBIDDEN'});
  const subject=create().forSession('pm','wrong-subject');
  await assert.rejects(subject.history('pm','weekly-maintenance',{},now),{code:'FORBIDDEN'});
  assert.equal((await create().history('pm','weekly-maintenance',{},now)).total,5);
 }finally{await f.close();}
});

test('BA1 SQL: exception inside transaction rolls back PM Task and BAU occurrence together',async()=>{
 const f=await postgresFixture();
 try{
  await f.admin.query('grant pm_workspace_writer to '+new URL(f.runtimeUrl).username);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic bau fixture')",[scope]);
  const state=seed(),empty={...structuredClone(state),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
  await f.admin.query('begin');await writePmState(f.admin,scope,empty,state);await f.admin.query('commit');
  const store=new PostgresBauStore(f.pool,scope),service=new BauService(store,'local-only-bau-signature-secret-long');
  await service.saveSchedule('pm','bau-pg-create-02',template(),now);
  await service.setStatus('pm','bau-pg-active-02','weekly-maintenance',1,'ACTIVE',now);
  const preview=await service.preview('alice','weekly-maintenance',window,now);
  await assert.rejects(store.transact(async draft=>{
   draft.ledger.occurrences['injected']= {scheduleId:'weekly-maintenance',originalRecurrenceId:'2026-10-19',taskId:'not-a-task',
     dueDate:'2026-10-23',createdBy:'alice',createdAt:now,calendarVersion:0};
   throw Error('ROLLBACK_TEST');
  }),/ROLLBACK_TEST/);
  const beforeCount=(await readPmState(f.admin,scope)).tasks.length;
  await assert.rejects(store.transact(async draft=>{
   const applied=applyCommand(draft.state,'alice',{requestId:'bau-pg-storage-failure',command:{type:'CREATE_TASK',fields:{
    ...template().task,title:'Must roll back after SQL failure',workType:'BAU',plannedStartDate:'2026-10-19',dueDate:'2026-10-23'}}},now);
   draft.state=applied.state;
   // The deferred FK fails at COMMIT, after both the native PM Task and its audit have been written.
   draft.ledger.occurrences[JSON.stringify(['weekly-maintenance','2026-10-19'])]={
    scheduleId:'weekly-maintenance',originalRecurrenceId:'2026-10-19',taskId:'missing-task-for-rollback-test',
    dueDate:'2026-10-23',createdBy:'alice',createdAt:now,calendarVersion:0};
   return applied.result;
  }),/foreign key/i);
  const afterFailure=await readPmState(f.admin,scope);
  assert.equal(afterFailure.tasks.length,beforeCount);
  assert.equal(afterFailure.activity.some(row=>row.requestId==='bau-pg-storage-failure'),false);
  assert.equal((await f.admin.query('select count(*)::int as n from pm_workspace.bau_occurrences where scope=$1',[scope])).rows[0].n,0);
  assert.equal((await service.confirm('alice',{requestId:'bau-pg-after-rollback',scheduleId:'weekly-maintenance',expectedVersion:2,
    previewToken:preview.token,selected:['2026-10-19']},now)).length,1);
 }finally{await f.close();}
});
