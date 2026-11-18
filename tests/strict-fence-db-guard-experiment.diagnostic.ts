import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {writePmState} from '../server/postgres-state.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import {BauService} from '../server/bau-service.ts';
import {PostgresBauStore} from '../server/bau-postgres.ts';

const scope='synthetic-db-guard-experiment';
const at='2026-10-09T03:00:00Z';
const team='MASTER_ORDER_ALLOCATION';
const diagnosticTeam='SYNTHETIC_GUARD_TEAM';
const oldName='Synthetic guard team';
const newName='Synthetic guard team renamed';
const cycleId='synthetic-guard-cycle';
const scheduleId='synthetic-guard-bau';
const denial='SYNTHETIC_TEST_ONLY_KPI_GUARD_CLOSED';
const createCycle={requestId:'synthetic-guard-period-create',command:{type:'CREATE_KPI_CYCLE',id:cycleId,
 teamId:team,periodSchemeId:'synthetic-monthly',month:'2026-10',
 manifest:[{kpiId:101,definitionVersion:1,title:'Synthetic KPI',unit:'%',aggregation:'SUM',
 direction:'HIGHER_IS_BETTER',target:'10',weightBps:10000,editorIds:['alice'],
 slots:[{inputKey:'monthly',required:true,sourceContract:'synthetic-source'}]}]}};
const definition={id:scheduleId,teamId:team,ownerId:'alice',
 task:{title:'Synthetic routine',description:'',workstream:'MASTER_DATA',projectId:'',ownerId:'alice',priority:'NORMAL' as const,estimatedHours:2,requiresReview:false},
 rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},dueRule:{kind:'CALENDAR_DAYS',offset:4}};
const bauRequest={requestId:'synthetic-guard-bau-create',command:{type:'SAVE_BAU_SCHEDULE',definition}};

// The marker is an operator assertion, not proof that the cluster is isolated.
// postgresFixture creates cluster-wide bootstrap roles; its cluster must be freshly
// created, runner-owned and disposable. The caller must stop or destroy the entire
// cluster independently, including after unknown creation or cleanup outcomes.
// Never run this fixture, especially its TRUNCATE CASCADE commands, on an existing cluster.
// Nothing here is a deployment mechanism.
test('test-only closed PostgreSQL guard experiment',{timeout:180000},async()=>{
 let stage='marker';
 let failureStage:string|undefined;
 const cleanupFailures:string[]=[];
 const diagnosticFailures:string[]=[];
 const names=new Set<string>();
 const unexpectedPoolErrors:unknown[]=[];
 let db:Awaited<ReturnType<typeof postgresFixture>>|undefined;
 let runtimePool:Pool|undefined;
 // Extract only validated generated identifiers, including from nested fixture errors.
 const collectNames=(error:unknown,seen=new Set<unknown>())=>{
  if(!error||seen.has(error))return;
  seen.add(error);
  if(error instanceof Error){
   for(const match of error.message.matchAll(/\b(?:pm_workspace_test_[a-f0-9]{12}|pm_test_[a-f0-9]{12})\b/g))names.add(match[0]);
   collectNames(error.cause,seen);
   if(error instanceof AggregateError)for(const nested of error.errors)collectNames(nested,seen);
  }
 };
 const bounded=async<T>(action:()=>Promise<T>):Promise<T>=>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([action(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('deadline')),30000);})]);}
  finally{if(timer)clearTimeout(timer);}
 };
 try{
  assert.equal(process.env.PM_TEST_OWNED_DISPOSABLE_CLUSTER,'fixture-cleanup-runner-v1');
  stage='fixture creation';
  db=await postgresFixture({timeoutMs:30000});
  const {admin}=db;
  runtimePool=new Pool({connectionString:db.runtimeUrl,ssl:false,max:2,connectionTimeoutMillis:30000,
   query_timeout:30000,options:'-c statement_timeout=30000 -c lock_timeout=5000'});
  runtimePool.on('error',error=>{unexpectedPoolErrors.push(error);});
  runtimePool.on('connect',client=>client.on('error',error=>{unexpectedPoolErrors.push(error);}));
  const pool=runtimePool;
  await admin.query("set statement_timeout='30s'");
  await admin.query("set lock_timeout='5s'");

  stage='identities and fixture-local BAU grant';
  const adminIdentity=(await admin.query(`select current_user as name,session_user as session,
   rolsuper from pg_roles where rolname=current_user`)).rows[0];
  assert.equal(adminIdentity.name,adminIdentity.session);
  assert.equal(adminIdentity.rolsuper,true);
  const runtimeIdentity=(await pool.query(`select current_user as name,session_user as session,
   rolsuper,rolbypassrls,rolinherit,pg_has_role(current_user,'pm_kpi_server','MEMBER') as kpi_role
   from pg_roles where rolname=current_user`)).rows[0];
  assert.match(runtimeIdentity.name,/^pm_test_[a-f0-9]+$/);
  assert.equal(runtimeIdentity.name,runtimeIdentity.session);
  assert.equal(runtimeIdentity.rolsuper,false);
  assert.equal(runtimeIdentity.rolbypassrls,false);
  assert.equal(runtimeIdentity.rolinherit,true);
  assert.equal(runtimeIdentity.kpi_role,true);
  // The validated random login is created and removed by the fixture.
  await admin.query(`grant pm_workspace_writer to ${runtimeIdentity.name}`);
  assert.equal((await pool.query("select pg_has_role(current_user,'pm_workspace_writer','MEMBER') as member")).rows[0].member,true);
  const rights=(await pool.query(`select c.relname,pg_get_userbyid(c.relowner) as owner,c.relrowsecurity as rls,
   has_table_privilege(current_user,c.oid,'SELECT') as can_read,
   has_table_privilege(current_user,c.oid,'UPDATE') as can_update,
   pg_has_role(current_user,c.relowner,'MEMBER') as owner_member,
   pg_has_role(current_user,c.relowner,'USAGE') as owner_usage,
   pg_has_role(current_user,c.relowner,'SET') as owner_set
   from pg_class c where c.oid in ('public.kpis'::regclass,'pm_workspace.kpi_period_cycles'::regclass)
   order by c.relname`)).rows;
  assert.equal(rights.length,2);
  for(const row of rights){
   assert.notEqual(row.owner,runtimeIdentity.name);
   assert.equal(row.owner_member,false);
   assert.equal(row.owner_usage,false);
   assert.equal(row.owner_set,false);
   assert.equal(row.rls,true);
   assert.equal(row.can_read,true);
   assert.equal(row.can_update,true);
  }

  // These PostgreSQL 17 role checks concern this fixture after its local grant;
  // they do not establish production grants or exclude all privileged paths.
  stage='synthetic seed';
  await admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic guard experiment')",[scope]);
  const state=materializeCurrent(fixture());
  state.members.forEach(row=>{row.email=row.id+'@example.invalid';row.googleSub='synthetic-'+row.id;});
  state.access={workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
   teamMemberships:[{id:'tm-alice',memberId:'alice',teamId:team,role:'TEAM_MEMBER',active:true,version:1,source:'MANUAL',createdAt:NOW,updatedAt:NOW}],
   projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
  const empty={...structuredClone(state),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
  await admin.query('begin');
  try{await writePmState(admin,scope,empty,state);await admin.query('commit');}
  catch(error){await admin.query('rollback');throw error;}
  await admin.query('insert into public.teams(team_id,team_name,sort_order,is_active) values($1,$2,100,true)',[diagnosticTeam,oldName]);
  await admin.query(`insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria)
   values(101,'Synthetic KPI','alice','MASTER&ORDER ALLOCATION',$1,'',10,0,'%','2026-01-01','2026-12-31','','{}'::json,1,3,'{}'::json),
   (102,'Synthetic Team KPI','alice',$2,$3,'',10,0,'%','2026-01-01','2026-12-31','','{}'::json,2,3,'{}'::json)`,[team,oldName,diagnosticTeam]);
  const period=new KpiPeriodService(new PostgresKpiPeriodStore(pool,scope));
  assert.deepEqual(await period.execute('pm',createCycle,at),{id:cycleId,version:1});

  const setGate=async(closed:boolean)=>{
   const changed=await admin.query("update pm_workspace.kpi_documents set body=jsonb_set(body,'{readOnly}',to_jsonb($1::boolean)) where kind='system' and id='writes' returning body->>'readOnly' as value",[closed]);
   assert.deepEqual(changed.rows,[{value:String(closed)}]);
  };
  const gate=async()=>(await admin.query("select body->>'readOnly' as value from pm_workspace.kpi_documents where kind='system' and id='writes'")).rows;
  const evidence=async()=>{
   const result:Record<string,unknown[]>={};
   for(const table of ['kpi_period_receipts','kpi_period_audit'])
    result[table]=(await admin.query(`select to_jsonb(r) as row from pm_workspace.${table} r order by to_jsonb(r)::text`)).rows.map(row=>row.row);
   for(const table of ['kpi_receipts','kpi_audit'])
    result[table]=(await admin.query(`select to_jsonb(r) as row from pm_workspace.${table} r order by to_jsonb(r)::text`)).rows.map(row=>row.row);
   return result;
  };
  const protectedRows=async()=>({
   classic:(await admin.query('select to_jsonb(r) as row from public.kpis r order by id')).rows.map(row=>row.row),
   period:(await admin.query('select to_jsonb(r) as row from pm_workspace.kpi_period_cycles r order by scope,id')).rows.map(row=>row.row),
   measurements:(await admin.query('select to_jsonb(r) as row from pm_workspace.kpi_period_measurements r order by to_jsonb(r)::text collate "C"')).rows.map(row=>row.row),
   publications:(await admin.query('select to_jsonb(r) as row from pm_workspace.kpi_period_publications r order by to_jsonb(r)::text collate "C"')).rows.map(row=>row.row)
  });
  const snapshot=async()=>({rows:await protectedRows(),evidence:await evidence()});
  type CascadeTable={oid:string;schema_name:string;table_name:string;relkind:string};
  const quoteIdentifier=(value:string)=>{
   assert.match(value,/^[A-Za-z_][A-Za-z0-9_$]*$/);
   return '"'+value.replace(/"/g,'""')+'"';
  };
  const cascadeClosure=async(table:string):Promise<CascadeTable[]>=>{
   const rows=(await admin.query(`with recursive closure(oid) as (
    select $1::regclass::oid
    union
    select dependent.oid from closure c cross join lateral (
     select con.conrelid as oid from pg_catalog.pg_constraint con
      where con.contype='f' and con.confrelid=c.oid
     union
     select inh.inhrelid as oid from pg_catalog.pg_inherits inh where inh.inhparent=c.oid
    ) dependent
   )
   select c.oid::text as oid,n.nspname as schema_name,c.relname as table_name,c.relkind
   from closure x join pg_catalog.pg_class c on c.oid=x.oid
   join pg_catalog.pg_namespace n on n.oid=c.relnamespace order by c.oid`,[table])).rows as CascadeTable[];
   assert.ok(rows.length>0);
   for(const row of rows){
    quoteIdentifier(row.schema_name);quoteIdentifier(row.table_name);
    assert.ok(['r','p'].includes(row.relkind));
   }
   return rows;
  };
  const cascadeRows=async(tables:CascadeTable[])=>{
   const result:Record<string,unknown[]>={};
   for(const table of tables){
    const name=quoteIdentifier(table.schema_name)+'.'+quoteIdentifier(table.table_name);
    result[table.oid]=(await admin.query(`select to_jsonb(r) as row from only ${name} r order by to_jsonb(r)::text collate "C"`)).rows.map(row=>row.row);
   }
   return result;
  };
  const teamRows=async()=>(await admin.query('select to_jsonb(r) as row from public.teams r where team_id=$1',[diagnosticTeam])).rows.map(row=>row.row);
  const runtimeQuery=async(sql:string,params:unknown[]=[])=>{
   const client=await pool.connect();
   let phase='setup';
   let reusable=false;
   try{
    await client.query('begin');
    await client.query("set local lock_timeout='5s'");
    await client.query("set local statement_timeout='30s'");
    phase='query';
    const result=await client.query(sql,params);
    phase='commit';
    await client.query('commit');
    reusable=true;
    return result;
   }catch(error){
    const e=error as {code?:string;message?:string};
    const exactDenial=phase==='query'&&e?.code==='P0001'&&e?.message===denial;
    try{await client.query('rollback');}
    catch(rollbackError){throw new AggregateError([error,rollbackError],'Runtime query and rollback failed',{cause:rollbackError});}
    reusable=exactDenial;
    throw error;
   }finally{client.release(!reusable);}
  };
  const denied=async(action:()=>Promise<unknown>)=>{
   await assert.rejects(action,error=>{
    const e=error as {code?:string;message?:string};
    return e.code==='P0001'&&e.message===denial;
   });
  };
  const classicUpdate='update public.kpis set actual=actual+1 where id=101 returning actual::text as actual';
  const periodUpdate="update pm_workspace.kpi_period_cycles set version=version+1,body=jsonb_set(body,'{version}',to_jsonb(version+1)) where scope=$1 and id=$2 returning version,body->>'version' as body_version";

  stage='closed application gate and direct negative controls';
  await setGate(true);
  const initial=await snapshot();
  assert.equal(initial.rows.classic.length,2);
  assert.equal(initial.rows.period.length,1);
  assert.deepEqual(initial.rows.classic.map(row=>(row as {id:number}).id),[101,102]);
  assert.equal((initial.rows.period[0] as {scope:string;id:string}).scope,scope);
  assert.equal((initial.rows.period[0] as {scope:string;id:string}).id,cycleId);
  assert.deepEqual(await period.execute('pm',createCycle,at),{id:cycleId,version:1});
  await assert.rejects(period.execute('pm',{...createCycle,requestId:'synthetic-guard-period-denied',command:{...createCycle.command,id:'synthetic-guard-other'}},at),{code:'READ_ONLY'});
  assert.deepEqual(await snapshot(),initial);
  assert.deepEqual((await runtimeQuery(classicUpdate)).rows,[{actual:'1'}]);
  const afterClassic=await snapshot();
  assert.equal((afterClassic.rows.classic[0] as {actual:number}).actual,1);
  assert.deepEqual(afterClassic.rows.period,initial.rows.period);
  assert.deepEqual(afterClassic.rows.measurements,initial.rows.measurements);
  assert.deepEqual(afterClassic.rows.publications,initial.rows.publications);
  assert.deepEqual(afterClassic.evidence,initial.evidence);
  assert.deepEqual((await runtimeQuery(periodUpdate,[scope,cycleId])).rows,[{version:2,body_version:'2'}]);
  const afterPeriod=await snapshot();
  assert.deepEqual(afterPeriod.rows.classic,afterClassic.rows.classic);
  assert.notDeepEqual(afterPeriod.rows.period,initial.rows.period);
  assert.deepEqual(afterPeriod.rows.measurements,initial.rows.measurements);
  assert.deepEqual(afterPeriod.rows.publications,initial.rows.publications);
  assert.deepEqual(afterPeriod.evidence,initial.evidence);
  assert.deepEqual(await gate(),[{value:'true'}]);

  stage='disposable cascade variant and privileged Team negative control';
  const teamTrigger=(await admin.query(`select t.tgenabled,pg_get_triggerdef(t.oid) as definition,
   n.nspname,p.proname,p.prosecdef from pg_trigger t join pg_proc p on p.oid=t.tgfoid
   join pg_namespace n on n.oid=p.pronamespace where t.tgrelid='public.teams'::regclass
   and not t.tgisinternal and t.tgname='pm_team_name_sync'`)).rows;
  assert.equal(teamTrigger.length,1);
  assert.ok(['O','A'].includes(teamTrigger[0].tgenabled));
  assert.equal(teamTrigger[0].nspname,'pm_workspace');
  assert.equal(teamTrigger[0].proname,'sync_kpi_team_name');
  assert.equal(teamTrigger[0].prosecdef,true);
  assert.match(teamTrigger[0].definition,/AFTER UPDATE OF team_name ON public\.teams/i);
  const teamFk=async()=>(await admin.query(`select c.conname,c.confupdtype,c.confdeltype from pg_constraint c
   where c.contype='f' and c.conrelid='public.kpis'::regclass and c.confrelid='public.teams'::regclass
   and c.conkey=ARRAY[(select attnum from pg_attribute where attrelid='public.kpis'::regclass and attname='team' and not attisdropped)]::smallint[]
   and c.confkey=ARRAY[(select attnum from pg_attribute where attrelid='public.teams'::regclass and attname='team_name' and not attisdropped)]::smallint[]`)).rows;
  const fk=await teamFk();
  assert.equal(fk.length,1);
  const quoted='"'+String(fk[0].conname).replace(/"/g,'""')+'"';
  const beforeAdaptation=await snapshot();
  await admin.query('begin');
  try{
   await admin.query(`alter table public.kpis drop constraint ${quoted}`);
   await admin.query(`alter table public.kpis add constraint ${quoted} foreign key (team) references public.teams(team_name) on update cascade on delete restrict`);
   await admin.query('commit');
  }catch(error){await admin.query('rollback');throw error;}
  const adapted=await teamFk();
  assert.equal(adapted.length,1);
  assert.equal(adapted[0].conname,fk[0].conname);
  assert.equal(adapted[0].confupdtype,'c');
  assert.equal(adapted[0].confdeltype,'r');
  assert.deepEqual(await snapshot(),beforeAdaptation);
  const teamKpi=async()=>(await admin.query('select id,team,team_id from public.kpis where id=102')).rows;
  assert.deepEqual(await teamKpi(),[{id:'102',team:oldName,team_id:diagnosticTeam}]);
  const preRenameTeam=await teamRows();
  const preRename=await snapshot();
  assert.equal(preRenameTeam.length,1);
  // Rolled-back negative control; this does not claim a committed bypass.
  await admin.query('begin');
  try{
   assert.deepEqual((await admin.query('update public.teams set team_name=$1 where team_id=$2 returning team_id,team_name',[newName,diagnosticTeam])).rows,[{team_id:diagnosticTeam,team_name:newName}]);
   assert.notDeepEqual(await teamRows(),preRenameTeam);
   assert.deepEqual(await teamKpi(),[{id:'102',team:newName,team_id:diagnosticTeam}]);
   const duringRename=await snapshot();
   assert.notDeepEqual(duringRename.rows.classic,preRename.rows.classic);
   assert.deepEqual(duringRename.rows.period,preRename.rows.period);
   assert.deepEqual(duringRename.rows.measurements,preRename.rows.measurements);
   assert.deepEqual(duringRename.rows.publications,preRename.rows.publications);
   assert.deepEqual(duringRename.evidence,preRename.evidence);
  }finally{await admin.query('rollback');}
  assert.deepEqual(await teamRows(),preRenameTeam);
  assert.deepEqual(await snapshot(),preRename);
  assert.deepEqual(await teamKpi(),[{id:'102',team:oldName,team_id:diagnosticTeam}]);
  assert.deepEqual(await gate(),[{value:'true'}]);

  stage='install test-only guard';
  await admin.query(`create function public.synthetic_test_only_kpi_guard() returns trigger language plpgsql as $$
   begin raise exception using errcode='P0001',message='SYNTHETIC_TEST_ONLY_KPI_GUARD_CLOSED'; end $$`);
  for(const table of ['public.kpis','pm_workspace.kpi_period_cycles']){
   await admin.query(`create trigger aa_synthetic_test_only_kpi_guard before insert or update or delete or truncate on ${table} for each statement execute function public.synthetic_test_only_kpi_guard()`);
   await admin.query(`alter table ${table} enable always trigger aa_synthetic_test_only_kpi_guard`);
  }
  const guardCatalog=(await admin.query(`select c.oid::regclass::text as table_name,t.tgtype::int as type,t.tgenabled
   from pg_trigger t join pg_class c on c.oid=t.tgrelid
   where c.oid in ('public.kpis'::regclass,'pm_workspace.kpi_period_cycles'::regclass)
   and t.tgname='aa_synthetic_test_only_kpi_guard' and not t.tgisinternal order by c.oid::regclass::text`)).rows;
  assert.equal(guardCatalog.length,2);
  for(const row of guardCatalog){assert.equal(row.type,62);assert.equal(row.tgenabled,'A');}

  stage='guard event checks and runtime updates';
  const beforeGuardChecks=await snapshot();
  // Zero-row statements prove statement-level firing without requiring valid new rows.
  for(const sql of [
   'insert into public.kpis(id) select 999 where false',
   'update public.kpis set actual=actual where false',
   'delete from public.kpis where false',
   "insert into pm_workspace.kpi_period_cycles(scope,id) select 'synthetic','none' where false",
   'update pm_workspace.kpi_period_cycles set version=version where false',
   'delete from pm_workspace.kpi_period_cycles where false'
  ])await denied(()=>admin.query(sql));
  for(const table of ['public.kpis','pm_workspace.kpi_period_cycles']){
   // Fixture-only. Refuse unsupported names or relations before opening a transaction.
   const closure=await cascadeClosure(table);
   const beforeCascade=await cascadeRows(closure);
   const beforeCascadeEvidence=await evidence();
   const issues:string[]=[];
   try{
    await admin.query('begin');
    await admin.query("set local lock_timeout='5s'");
    await admin.query("set local statement_timeout='30s'");
    await denied(()=>admin.query(`truncate ${table} cascade`));
   }catch{issues.push('Cascade guard denial or transaction setup failed');}
   try{await admin.query('rollback');}
   catch{issues.push('Cascade rollback failed or is uncertain');}
   try{assert.deepEqual(await cascadeClosure(table),closure);}
   catch{issues.push('Cascade closure verification failed');}
   try{assert.deepEqual(await cascadeRows(closure),beforeCascade);}
   catch{issues.push('Cascade row restoration could not be verified');}
   try{assert.deepEqual(await evidence(),beforeCascadeEvidence);}
   catch{issues.push('Cascade evidence restoration could not be verified');}
   if(issues.length){diagnosticFailures.push(...issues);throw new Error('Cascade verification failed');}
  }
  assert.deepEqual(await snapshot(),beforeGuardChecks);
  await denied(()=>runtimeQuery(classicUpdate));
  assert.deepEqual(await snapshot(),beforeGuardChecks);
  await denied(()=>runtimeQuery(periodUpdate,[scope,cycleId]));
  assert.deepEqual(await snapshot(),beforeGuardChecks);
  assert.deepEqual(await gate(),[{value:'true'}]);
  assert.deepEqual((await runtimeQuery('select id,actual::text as actual from public.kpis where id=101')).rows,[{id:'101',actual:'1'}]);
  const detail=await period.detail('pm',cycleId);
  assert.equal(detail.id,cycleId);
  assert.equal(detail.version,2);

  stage='guarded privileged Team rename';
  const beforeRename=await snapshot();
  const beforeTeam=await teamRows();
  await denied(()=>admin.query('update public.teams set team_name=$1 where team_id=$2 returning team_id,team_name',[newName,diagnosticTeam]));
  assert.deepEqual(await teamRows(),beforeTeam);
  assert.deepEqual(await snapshot(),beforeRename);
  assert.deepEqual(await teamKpi(),[{id:'102',team:oldName,team_id:diagnosticTeam}]);

  stage='BAU isolation with broad application gate open';
  await setGate(false);
  assert.deepEqual(await gate(),[{value:'false'}]);
  const beforeBau=await snapshot();
  const schedules=async()=>(await admin.query('select id,team_id,version,status,body from pm_workspace.bau_schedules where scope=$1 and id=$2',[scope,scheduleId])).rows;
  const versions=async()=>(await admin.query('select version,body from pm_workspace.bau_schedule_versions where scope=$1 and schedule_id=$2',[scope,scheduleId])).rows;
  const receipts=async()=>(await admin.query('select actor_id,request_id,body from pm_workspace.bau_receipts where scope=$1 and actor_id=$2 and request_id=$3',[scope,'pm',bauRequest.requestId])).rows;
  assert.deepEqual(await schedules(),[]);
  assert.deepEqual(await versions(),[]);
  assert.deepEqual(await receipts(),[]);
  const bau=new BauService(new PostgresBauStore(pool,scope),'synthetic-bau-signature-secret-long-enough');
  const result={id:scheduleId,version:1};
  assert.deepEqual(await bau.executeBound('pm',bauRequest,at),result);
  const saved=await schedules(),history=await versions();
  assert.equal(saved.length,1);
  assert.equal(history.length,1);
  const {calendarVersion,...document}=saved[0].body;
  assert.equal(calendarVersion,0);
  assert.deepEqual(document,{...definition,status:'DRAFT',version:1,
   segments:[{effectiveFrom:definition.rule.anchor,rule:definition.rule,dueRule:definition.dueRule,task:definition.task,version:1}],
   createdBy:'pm',createdAt:at,updatedAt:at,storageFormat:1,occurrenceOverrides:{}});
  assert.deepEqual(saved,[{id:scheduleId,team_id:team,version:1,status:'DRAFT',body:{...document,calendarVersion}}]);
  assert.deepEqual(history,[{version:1,body:{...document,calendarVersion}}]);
  const commandHash='b4c8e8949c19af7fa707cd34f6f162140eda22440ce58c48cdec59a3b7ea836c';
  assert.deepEqual(await receipts(),[{actor_id:'pm',request_id:bauRequest.requestId,body:{
   hash:'2122c39dd0d2b6663d5d6f9024d606ca0f6cc10335c5a210e42599777b84301b',
   action:'SAVE',scheduleId,result,binding:{version:1,commandHash}}}]);
  assert.deepEqual(await bau.boundOutcome('pm',bauRequest,at),{
   status:'completed',requestId:bauRequest.requestId,bindingVersion:1,commandHash,result});
  assert.deepEqual(await snapshot(),beforeBau);
  assert.deepEqual(await gate(),[{value:'false'}]);
  await setGate(true);

  stage='privileged trigger-disable bypass';
  const beforeBypass=await snapshot();
  await admin.query('alter table public.kpis disable trigger aa_synthetic_test_only_kpi_guard');
  const enabled=(await admin.query("select tgenabled from pg_trigger where tgrelid='public.kpis'::regclass and tgname='aa_synthetic_test_only_kpi_guard'")).rows;
  assert.deepEqual(enabled,[{tgenabled:'D'}]);
  assert.deepEqual((await admin.query(classicUpdate)).rows,[{actual:'2'}]);
  const afterBypass=await snapshot();
  assert.equal((afterBypass.rows.classic[0] as {actual:number}).actual,2);
  assert.notDeepEqual(afterBypass.rows.classic,beforeBypass.rows.classic);
  assert.deepEqual(afterBypass.rows.period,beforeBypass.rows.period);
  assert.deepEqual(afterBypass.rows.measurements,beforeBypass.rows.measurements);
  assert.deepEqual(afterBypass.rows.publications,beforeBypass.rows.publications);
  assert.deepEqual(afterBypass.evidence,beforeBypass.evidence);
  await admin.query('alter table public.kpis enable always trigger aa_synthetic_test_only_kpi_guard');
  await denied(()=>runtimeQuery(classicUpdate));
  assert.deepEqual(await snapshot(),afterBypass);
  assert.deepEqual(await gate(),[{value:'true'}]);
  // Both bypasses are negative controls, not security passes. The Team control
  // was rolled back; trigger versus cascade is not independently identified.
 }catch(error){
  failureStage=stage;
  collectNames(error);
 }finally{
  if(runtimePool){try{await bounded(()=>runtimePool!.end());}catch(error){collectNames(error);cleanupFailures.push('test pool cleanup unresolved');}}
  if(db){try{await db.close();}catch(error){collectNames(error);cleanupFailures.push('fixture cleanup unresolved');}}
  if(unexpectedPoolErrors.length)cleanupFailures.push('unexpected test pool client error');
 }
 // A client timeout or socket destruction does not establish server termination.
 // Cleanup is not guaranteed; the caller must destroy the disposable cluster.
 // Never expose raw errors, SQL, URLs, passwords or credentials.
 const safeNames=[...names].sort().join(', ');
 const failures=[...(failureStage?[new Error(`Synthetic diagnostic failed at ${failureStage}`)]:[]),
  ...diagnosticFailures.map(message=>new Error(message)),
  ...cleanupFailures.map(message=>new Error(message))];
 if(failures.length)throw new AggregateError(failures,`Synthetic diagnostic failure or unresolved cleanup${safeNames?'; generated names: '+safeNames:''}`);
 // This local experiment establishes no admission binding, pre-hold completion,
 // revocation ordering, complete writer inventory, privileged-operator control,
 // restore-resistant authority, disconnected detection interlock or deployed wiring.
 // Owners and superusers can disable ordinary triggers. No global no-gap guarantee,
 // protected evidence or production readiness follows from this closed local scope.
});
