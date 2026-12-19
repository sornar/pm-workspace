import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool,type Client} from 'pg';
import {PostgresStateStore,readPmState,writePmState} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {PostgresWriteCutover,type KpiWriteIntent} from '../server/write-cutover.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {applyCommand,commandHash} from '../src/domain/engine.ts';
import {receiptResult} from '../src/domain/private-records.ts';
import {parseEnvelope} from '../src/domain/validation.ts';
import {envelope,fixture} from './fixtures.ts';
import {postgresFixture} from './support/postgres-fixture.ts';

const scope='test-scope';
const teamId='MASTER_ORDER_ALLOCATION';
const originalName='MASTER&ORDER ALLOCATION';
const newName='Master and Order Allocation (fixture)';
const pausedName='Held Team rename (fixture)';
const targetKpis=[3101,3102];
const unrelatedKpi=3199;
const held={code:'55000'};
const unauthorized={code:'42501'};

function gate(){
 let open!:()=>void;
 const wait=new Promise<void>(resolve=>{open=resolve;});
 return {open,wait};
}

async function seed(db:Awaited<ReturnType<typeof postgresFixture>>){
 const legacyUser=randomUUID();
 const state=materializeCurrent({...fixture(),tasks:[]});
 const empty={...structuredClone(state),members:[],tasks:[],projects:[],links:[],updates:[],activity:[],current:[]};
 await db.admin.query('begin');
 try{
  await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic team cutover')",[scope]);
  await writePmState(db.admin,scope,empty,state);
  await db.admin.query('insert into auth.users(id) values($1)',[legacyUser]);
  await db.admin.query("insert into public.app_users(user_id,username,authority) values($1,'fixture-editor','editor')",[legacyUser]);
  await db.admin.query("insert into public.user_team_access(user_id,team_name) values($1,$2),($1,'DATA&REPORT')",[legacyUser,originalName]);
  for(const [id,name,stableId,workstream] of [
   [targetKpis[0],originalName,teamId,'MASTER_DATA'],[targetKpis[1],originalName,teamId,null],[unrelatedKpi,'DATA&REPORT','DATA_REPORT',null],
  ] as const){
   await db.admin.query(`insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,
    smart,sort_order,rating_grade,rating_criteria,workstream_scope,workstream_id)
    values($1,'Fixture KPI','fixture-editor',$2,$3,'',95.25,92.5,'%','2026-01-01','2026-12-31','Synthetic',
    '{}'::json,1,3,'{}'::json,$4,$5)`,[id,name,stableId,workstream?scope:null,workstream]);
  }
  await db.admin.query('commit');
 }catch(error){await db.admin.query('rollback');throw error;}
 return legacyUser;
}

async function nativeRows(db:Client,legacyUser:string){
 const team=(await db.query('select to_jsonb(t)-\'updated_at\' as fields from public.teams as t where team_id=$1',[teamId])).rows[0].fields as Record<string,unknown>;
 const kpis=(await db.query(`select id::int, team, pm_revision::int as revision, to_jsonb(k)-array['team','pm_revision','updated_at'] as fields
  from public.kpis as k where id=any($1::bigint[]) order by id`,[[...targetKpis,unrelatedKpi]])).rows;
 const legacy=(await db.query('select team_name as name,user_id::text as user,created_at::text as created from public.user_team_access where user_id=$1 order by team_name',[legacyUser])).rows;
 const workstream=(await db.query('select id,"teamId" from pm_workspace.pm_workstreams where scope=$1 and id=$2',[scope,'MASTER_DATA'])).rows[0];
 return {team,kpis,legacy,workstream};
}

function assertRename(before:Awaited<ReturnType<typeof nativeRows>>,after:Awaited<ReturnType<typeof nativeRows>>,from:string,to:string){
 assert.deepEqual(after.team,{...before.team,team_name:to});
 assert.deepEqual(after.kpis,before.kpis.map(row=>targetKpis.includes(row.id)?{...row,team:to,revision:row.revision+1}:row));
 assert.deepEqual(new Map(after.legacy.map(row=>[row.name,row])),new Map(before.legacy.map(row=>{
  const renamed=row.name===from?{...row,name:to}:row;return [renamed.name,renamed];
 })));
 assert.deepEqual(after.workstream,before.workstream);
}

async function assertOwnerHeld(db:Client,sql:string){
 // Roll back even an unexpected success. Truncation probes run only in this disposable DB.
 await db.query('begin');
 try{await assert.rejects(db.query(sql),held);}
 finally{await db.query('rollback');}
}

test('Team cutover fences raw writes and preserves native rename cascades',{timeout:60_000},async()=>{
 const db=await postgresFixture(),roles:string[]=[],pools:Pool[]=[];
 const actor='synthetic-team-operator';
 const release=gate();
 let paused:Promise<unknown>|undefined;
 async function login(grant:'pm_cutover_team_operator'|'pm_workspace_writer'|'pm_cutover_ingress'|'pm_kpi_server'|'service_role'){
  const name='pm_team_fixture_'+randomBytes(6).toString('hex'),password=randomBytes(24).toString('hex');
  await db.admin.query(`create role ${name} login password '${password}' nosuperuser nocreatedb nocreaterole inherit nobypassrls`);
  roles.push(name);
  await db.admin.query(`grant ${grant} to ${name}`);
  const url=new URL(db.adminUrl);url.username=name;url.password=password;
  const pool=new Pool({connectionString:url.href,ssl:false,max:1});pools.push(pool);
  return {name,pool};
 }
 async function deployment(name:string){
  const team=await login('pm_cutover_team_operator'),workspace=await login('pm_workspace_writer');
  const kpi=await login('pm_kpi_server'),ingress=await login('pm_cutover_ingress');
  for(const [kind,loginName] of [['team',team.name],['workspace',workspace.name],['kpi',kpi.name],['ingress',ingress.name]]){
   await db.admin.query('select pm_cutover.register_writer($1,$2,$3,$4)',[loginName,kind,scope,name]);
  }
  const control=new PostgresWriteCutover(ingress.pool,workspace.pool,scope);
  return {team:team.pool,teamLogin:team.name,workspace:workspace.pool,kpi:kpi.pool,ingress:ingress.pool,control};
 }
 type Deployment=Awaited<ReturnType<typeof deployment>>;
 const close=()=>db.admin.query('select pm_cutover.close_generation()');
 const open=(name:string)=>db.admin.query('select pm_cutover.reopen($1,$2)',[name,scope]);
 const receipt=async(request:string)=>{
  const result=await db.admin.query(`select a.status,a.epoch::int,r.result from pm_cutover.admission as a
   left join pm_cutover.team_rename_receipt as r on r.admission_ordinal=a.ordinal
   where a.scope=$1 and a.lane='team' and a.actor=$2 and a.request=$3`,[scope,actor,request]);
  return result.rows[0];
 };
 const digest=(ingress:Pool,from:string,to:string)=>ingress.query('select pm_cutover.team_rename_digest($1,$2,$3) as digest',[teamId,from,to]);
 async function reserve(worker:Deployment,request:string,from:string,to:string){
  const fingerprint=String((await digest(worker.ingress,from,to)).rows[0].digest);
  const args=[scope,'team',actor,request,fingerprint];
  const decision=(await worker.ingress.query('select pm_cutover.reserve($1,$2,$3,$4,$5) as decision',args)).rows[0].decision;
  return {decision,args};
 }
 const rename=async(connection:Pick<Pool,'query'>,request:string,from:string,to:string)=>{
  const result=await connection.query('select pm_cutover.rename_team($1,$2,$3,$4,$5,$6) as result',[scope,actor,request,teamId,from,to]);
  return result.rows[0].result;
 };

 try{
  const legacyUser=await seed(db),legacy=await login('service_role');
  await db.admin.query("set statement_timeout='5s'");
  await db.admin.query(`create function pm_workspace.fixture_legacy_team_write(text,text) returns void
    language sql security definer set search_path=pg_catalog as $$
      update public.teams set team_name=$2 where team_id=$1
    $$;
    revoke all on function pm_workspace.fixture_legacy_team_write(text,text) from public;
    grant execute on function pm_workspace.fixture_legacy_team_write(text,text) to ${legacy.name};
    grant usage on schema pm_workspace to ${legacy.name}`);
  const legacyCall=()=>legacy.pool.query('select pm_workspace.fixture_legacy_team_write($1,$2)',[teamId,originalName]);
  await legacyCall();

  const cascadeConstraints=(await db.admin.query(`select c.relname as relation, fk.confdeltype as on_delete
   from pg_constraint as fk join pg_class as c on c.oid=fk.conrelid
   where fk.contype='f' and fk.confrelid='public.teams'::regclass and fk.confupdtype='c'
    and fk.conrelid in ('public.kpis'::regclass,'public.user_team_access'::regclass) order by relation`)).rows;
  assert.deepEqual(cascadeConstraints,[{relation:'kpis',on_delete:'r'},{relation:'user_team_access',on_delete:'r'}]);
  const baseline=await nativeRows(db.admin,legacyUser);
  assert.equal(baseline.team.team_name,originalName);
  assert.deepEqual(baseline.kpis.map(row=>row.revision),[1,1,1]);
  assert.deepEqual(baseline.workstream,{id:'MASTER_DATA',teamId});
  assert.equal(baseline.legacy.length,2);

  await close();
  const current=await deployment('synthetic-team-current');
  const clean=await deployment('synthetic-team-clean-fallback');
  const fallback=await deployment('synthetic-team-held-fallback');
  await db.admin.query(`grant usage on schema pm_workspace to ${current.teamLogin};
   grant execute on function pm_workspace.fixture_legacy_team_write(text,text) to ${current.teamLogin}`);
  for(const lane of ['classic','period','workspace','bau','auth','scim','limiter','google_groups','automation','team']){
   await db.admin.query("select pm_cutover.resolve_inherited_hold('*',$1,'synthetic compatibility cohort verified empty')",[lane]);
  }
  await open('synthetic-team-current');

  // The Team operator can use only its narrow entry point. Its login has no raw table privileges.
  await assert.rejects(current.team.query('update public.teams set team_name=team_name'),unauthorized);
  await assert.rejects(current.team.query('update public.kpis set actual=actual where id=3101'),unauthorized);
  await assert.rejects(current.team.query('select * from pm_cutover.team_rename_permit'),unauthorized);
  await assert.rejects(current.kpi.query('update public.kpis set actual=actual where id=3101'),held);
  await assert.rejects(legacyCall(),held);
  await assertOwnerHeld(db.admin,'update public.teams set team_name=team_name where team_id=\'MASTER_ORDER_ALLOCATION\'');
  await assertOwnerHeld(db.admin,'update public.kpis set actual=actual where id=3101');
  await assertOwnerHeld(db.admin,'update public.user_team_access set team_name=team_name');
  await assertOwnerHeld(db.admin,'update public.app_users set is_active=is_active');
  await assertOwnerHeld(db.admin,'truncate public.user_team_access');
  await assertOwnerHeld(db.admin,'truncate public.app_users cascade');
  await assertOwnerHeld(db.admin,'truncate public.kpis');
  await assertOwnerHeld(db.admin,'truncate public.teams cascade');
  assert.deepEqual(await nativeRows(db.admin,legacyUser),baseline);

  const forwardRequest='team-fixture-forward',forwardExpected={teamId,oldName:originalName,newName};
  assert.equal((await reserve(current,forwardRequest,originalName,newName)).decision,'reserved');
  await assert.rejects(rename(current.workspace,forwardRequest,originalName,newName),unauthorized);
  await assert.rejects(rename(clean.team,forwardRequest,originalName,newName),held);
  await assert.rejects(rename(current.team,forwardRequest,originalName,'Copied and altered name'),{code:'22023'});
  assert.equal((await receipt(forwardRequest)).status,'reserved');
  assert.deepEqual(await nativeRows(db.admin,legacyUser),baseline);

  const contender=await current.team.connect();
  try{
   await db.admin.query('begin');
   await db.admin.query("select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))");
   await contender.query('begin');
   await contender.query("set local statement_timeout='3s'");
   await assert.rejects(rename(contender,forwardRequest,originalName,newName),{...held,message:'KPI writer is busy'});
   assert.deepEqual(await receipt(forwardRequest),{status:'reserved',epoch:1,result:null});
   assert.deepEqual(await nativeRows(db.admin,legacyUser),baseline);
  }finally{
   try{await db.admin.query('rollback');}
   finally{await contender.query('rollback').catch(()=>{});contender.release();}
  }

  const client=await current.team.connect();
  try{
   await client.query('begin');
   assert.deepEqual(await rename(client,forwardRequest,originalName,newName),forwardExpected);
   await client.query('savepoint appended');
   try{
    await assert.rejects(client.query('select pm_workspace.fixture_legacy_team_write($1,$2)',[teamId,'Appended raw rename (fixture)']),held);
   }finally{await client.query('rollback to savepoint appended');}
   await client.query('commit');
  }catch(error){await client.query('rollback').catch(()=>{});throw error;}
  finally{client.release();}
  const renamed=await nativeRows(db.admin,legacyUser);
  assertRename(baseline,renamed,originalName,newName);
  assert.deepEqual(await receipt(forwardRequest),{status:'committed',epoch:1,result:forwardExpected});
  assert.deepEqual(await rename(current.team,forwardRequest,originalName,newName),forwardExpected);
  assert.deepEqual(await nativeRows(db.admin,legacyUser),renamed);

  const invalidRequest='team-fixture-stale';
  const stale=await reserve(current,invalidRequest,originalName,pausedName);
  assert.equal(stale.decision,'reserved');
  await assert.rejects(rename(current.team,invalidRequest,originalName,pausedName),held);
  await current.ingress.query('select pm_cutover.reject($1,$2,$3,$4,$5)',stale.args);
  assert.deepEqual(await receipt(invalidRequest),{status:'rejected',epoch:1,result:null});
  assert.deepEqual(await nativeRows(db.admin,legacyUser),renamed);
  assert.equal((await db.admin.query('select count(*)::int as count from pm_cutover.team_rename_permit')).rows[0].count,0);

  // A private receipt alone must complete its workspace admission before fallback.
  const report=parseEnvelope(envelope({type:'issue.create',issueType:'BUG',severity:'MAJOR',confidential:true,
   title:'Synthetic incident',description:'Synthetic report'}));
  const reportIntent={lane:'workspace' as const,actorId:'alice',requestId:report.requestId,digest:commandHash(report.command)};
  assert.equal(await current.control.reserve(reportIntent),'reserved');
  const privateStore=(writer:typeof current)=>new PostgresStateStore('postgresql://fixture:fixture@fixture.supabase.co/postgres',scope,writer.workspace,writer.control);
  const filed=await new Repository(privateStore(current)).transact(state=>applyCommand(state,'alice',report),reportIntent);
  assert.equal(await current.control.isWorkspaceReceipt('alice',report.requestId,reportIntent.digest),true);
  assert.equal(await current.control.reserve(reportIntent),'committed');

  // With no unresolved work a fresh enrolled fallback can execute a separately admitted reverse rename.
  await close();await open('synthetic-team-clean-fallback');
  assert.equal(await clean.control.isWorkspaceReceipt('alice',report.requestId,reportIntent.digest),true);
  const restored=privateStore(clean);
  const replay=await restored.withWriter(()=>restored.receipt('alice',report.requestId));
  assert.equal(replay?.requestHash,reportIntent.digest);
  assert.deepEqual(receiptResult(replay!.result),filed);
  assert.equal((await db.admin.query('select 1 from pm_workspace.pm_issue_records where scope=$1',[scope])).rowCount,1);
  assert.equal((await db.admin.query('select 1 from pm_workspace.pm_event_requests where scope=$1 and request_id=$2',[scope,report.requestId])).rowCount,0);
  await assert.rejects(rename(current.team,forwardRequest,originalName,newName),held);
  assert.deepEqual(await rename(clean.team,forwardRequest,originalName,newName),forwardExpected);
  const reverseRequest='team-fixture-reverse',reverseExpected={teamId,oldName:newName,newName:originalName};
  assert.equal((await reserve(clean,reverseRequest,newName,originalName)).decision,'reserved');
  assert.deepEqual(await rename(clean.team,reverseRequest,newName,originalName),reverseExpected);
  const reversed=await nativeRows(db.admin,legacyUser);
  assertRename(renamed,reversed,newName,originalName);
  assert.deepEqual(await receipt(reverseRequest),{status:'committed',epoch:2,result:reverseExpected});

  const pausedRequest='team-fixture-paused-before-claim';
  assert.equal((await reserve(clean,pausedRequest,originalName,pausedName)).decision,'reserved');
  paused=release.wait.then(()=>rename(clean.team,pausedRequest,originalName,pausedName));
  assert.deepEqual(await receipt(pausedRequest),{status:'reserved',epoch:2,result:null});
  await close();await open('synthetic-team-held-fallback');
  release.open();await assert.rejects(paused,held);
  await assert.rejects(rename(fallback.team,pausedRequest,originalName,pausedName),held);
  assert.equal((await reserve(fallback,'team-fixture-rekeyed',originalName,pausedName)).decision,'held');
  assert.deepEqual(await receipt(pausedRequest),{status:'quarantined',epoch:2,result:null});
  assert.deepEqual(await rename(fallback.team,reverseRequest,newName,originalName),reverseExpected);
  assert.deepEqual(await nativeRows(db.admin,legacyUser),reversed);
  assert.deepEqual((await db.admin.query("select pm_cutover.scope_held($1,'team') as team, pm_cutover.scope_held($1,'classic') as classic",[scope])).rows[0],{team:true,classic:true});
  assert.equal((await db.admin.query("select pm_cutover.scope_held('another-test-scope','classic') as held")).rows[0].held,true);
  assert.equal(await fallback.control.reserve({lane:'classic',actorId:'pm',requestId:'classic-fixture-held-by-team',digest:'a'.repeat(64)}),'held');

  const task=parseEnvelope(envelope({type:'CREATE_TASK',fields:{title:'Independent fallback task',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:2}}));
  const intent:KpiWriteIntent={lane:'workspace',actorId:'pm',requestId:task.requestId,digest:commandHash(task.command)};
  assert.equal(await fallback.control.reserve(intent),'reserved');
  const adapter=new PostgresStateStore('postgresql://fixture:fixture@fixture.supabase.co/postgres',scope,fallback.workspace,fallback.control);
  const independent=await new Repository(adapter).transact(state=>applyCommand(state,'pm',task),intent);
  assert.equal((await readPmState(db.admin,scope)).tasks.find(row=>row.id===independent.id)?.title,'Independent fallback task');
  assert.equal((await db.admin.query('select count(*)::int as count from pm_cutover.team_rename_permit')).rows[0].count,0);
  assert.deepEqual(await nativeRows(db.admin,legacyUser),reversed);
 }finally{
  release.open();if(paused)await Promise.allSettled([paused]);
  await Promise.all(pools.map(pool=>pool.end()));
  try{
   await db.admin.query('drop function if exists pm_workspace.fixture_legacy_team_write(text,text)');
   for(const name of roles){
    await db.admin.query(`revoke usage on schema pm_workspace from ${name}`);
    await db.admin.query(`drop role ${name}`);
   }
  }finally{await db.close();}
 }
});
