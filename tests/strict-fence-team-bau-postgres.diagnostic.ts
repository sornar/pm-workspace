import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {writePmState} from '../server/postgres-state.ts';
import {BauService} from '../server/bau-service.ts';
import {PostgresBauStore} from '../server/bau-postgres.ts';

const scope='synthetic-team-bau-diagnostic';
const at='2026-10-09T03:00:00Z';
const team='MASTER_ORDER_ALLOCATION';
const diagnosticTeam='SYNTHETIC_DIAGNOSTIC_TEAM';
const oldName='Synthetic diagnostic team';
const newName='Synthetic diagnostic team renamed';
const template={id:'synthetic-diagnostic-bau',teamId:team,ownerId:'alice',task:{title:'Synthetic routine',description:'',workstream:'MASTER_DATA',projectId:'',ownerId:'alice',priority:'NORMAL' as const,estimatedHours:2,requiresReview:false},rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},dueRule:{kind:'CALENDAR_DAYS',offset:4}};

// A reproduced bypass is a negative control, not a security PASS.
test('synthetic Team and BAU diagnostic: privileged bypass is not a security PASS',{timeout:180000},async t=>{
 const db=await postgresFixture();
 try{
  // This membership is an assumption confined to the disposable fixture.
  const login=new URL(db.runtimeUrl).username;
  assert.match(login,/^pm_test_[a-f0-9]+$/);
  const runtimeIdentity=(await db.pool.query("select current_user as current_user,session_user as session_user,pg_has_role(current_user,'pm_kpi_server','MEMBER') as kpi_role")).rows[0];
  assert.equal(runtimeIdentity.current_user,login);
  assert.equal(runtimeIdentity.session_user,login);
  assert.equal(runtimeIdentity.kpi_role,true);
  await db.admin.query(`grant pm_workspace_writer to ${login}`);
  assert.equal((await db.pool.query("select pg_has_role(current_user,'pm_workspace_writer','MEMBER') as member")).rows[0].member,true);
  const adminIdentity=(await db.admin.query('select current_user as current_user,session_user as session_user')).rows[0];
  console.log(JSON.stringify({phase:'synthetic-identities',privilegedFixtureAdmin:adminIdentity,fixtureRuntime:runtimeIdentity,fixtureOnlyGrant:'pm_workspace_writer'}));

  await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic team bau diagnostic')",[scope]);
  const state=materializeCurrent(fixture());
  state.members.forEach(row=>{row.email=row.id+'@example.invalid';row.googleSub='synthetic-'+row.id;});
  state.access={workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[{id:'tm-alice',memberId:'alice',teamId:team,role:'TEAM_MEMBER',active:true,version:1,source:'MANUAL',createdAt:NOW,updatedAt:NOW}],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
  const empty={...structuredClone(state),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
  await db.admin.query('begin');
  try{await writePmState(db.admin,scope,empty,state);await db.admin.query('commit');}
  catch(error){await db.admin.query('rollback');throw error;}
  await db.admin.query('insert into public.teams(team_id,team_name,sort_order,is_active) values($1,$2,100,true)',[diagnosticTeam,oldName]);
  await db.admin.query("insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria) values(101,'Synthetic diagnostic KPI','alice',$1,$2,'',10,0,'%','2026-01-01','2026-12-31','','{}'::json,1,3,'{}'::json)",[oldName,diagnosticTeam]);
  const gate=async()=>(await db.admin.query("select body->>'readOnly' as value from pm_workspace.kpi_documents where kind='system' and id='writes'")).rows;
  const closeGate=async()=>{await db.admin.query("update pm_workspace.kpi_documents set body=jsonb_set(body,'{readOnly}','true') where kind='system' and id='writes'");assert.deepEqual(await gate(),[{value:'true'}]);};
  const evidence=async()=>{
   const result:Record<string,unknown[]>={};
   for(const table of ['bau_schedules','bau_schedule_versions','bau_occurrences','bau_receipts','kpi_period_receipts','kpi_period_audit','request_receipts','activity_events','pm_event_requests']){
    result[table]=(await db.admin.query(`select to_jsonb(r) as row from pm_workspace.${table} r where scope=$1 order by to_jsonb(r)::text`,[scope])).rows.map(row=>row.row);
   }
   for(const table of ['kpi_receipts','kpi_audit'])result[table]=(await db.admin.query(`select to_jsonb(r) as row from pm_workspace.${table} r order by to_jsonb(r)::text`)).rows.map(row=>row.row);
   return result;
  };

  await t.test('cooperative BAU gate diagnostic through fixture runtime role',async()=>{
   const bau=new BauService(new PostgresBauStore(db.pool,scope),'synthetic-bau-signature-secret-long-enough');
   await bau.saveSchedule('pm','synthetic-bau-create',template,at);
   await bau.executeBound('pm',{requestId:'synthetic-bau-activate',command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:template.id,version:1,status:'ACTIVE'}},at);
   await closeGate();
   const before=await evidence();
   const list=await bau.list('pm');
   assert.equal(list.sourceState,'AVAILABLE');
   assert.ok(list.items.some(item=>item.id===template.id),'Seeded schedule must be visible through BauService.list');
   await assert.rejects(bau.executeBound('pm',{requestId:'synthetic-bau-fresh',command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:template.id,version:2,status:'PAUSED'}},at),{code:'READ_ONLY'});
   assert.deepEqual(await evidence(),before);
   assert.deepEqual(await gate(),[{value:'true'}]);
   console.log(JSON.stringify({phase:'synthetic-bau-closed',readIdentity:'fixture runtime role',scheduleVisible:true,freshCommand:'READ_ONLY'}));
  });

  await closeGate();
  const runtimeRead=(await db.pool.query('select id,team,team_id from public.kpis where id=101')).rows;
  assert.deepEqual(runtimeRead,[{id:'101',team:oldName,team_id:diagnosticTeam}]);
  console.log(JSON.stringify({phase:'synthetic-runtime-kpi-read',identity:'fixture runtime role',rows:runtimeRead}));

  const catalog=(await db.admin.query(`select t.tgname,t.tgenabled,pg_get_triggerdef(t.oid) as trigger_definition,
   n.nspname as function_schema,p.proname,p.prosecdef
   from pg_trigger t join pg_proc p on p.oid=t.tgfoid join pg_namespace n on n.oid=p.pronamespace
   where t.tgrelid='public.teams'::regclass and not t.tgisinternal and t.tgname='pm_team_name_sync'`)).rows;
  assert.equal(catalog.length,1);
  assert.ok(['O','A'].includes(catalog[0].tgenabled));
  assert.equal(catalog[0].function_schema,'pm_workspace');
  assert.equal(catalog[0].proname,'sync_kpi_team_name');
  assert.equal(catalog[0].prosecdef,true);
  assert.match(catalog[0].trigger_definition,/AFTER UPDATE OF team_name ON public\.teams/i);
  console.log(JSON.stringify({phase:'synthetic-team-catalog',catalog}));

  const teamFk=async()=>(await db.admin.query(`select c.conname,c.confupdtype,c.confdeltype,pg_get_constraintdef(c.oid) as definition
   from pg_constraint c
   where c.contype='f' and c.conrelid='public.kpis'::regclass and c.confrelid='public.teams'::regclass
    and c.conkey=ARRAY[(select attnum from pg_attribute where attrelid='public.kpis'::regclass and attname='team' and not attisdropped)]::smallint[]
    and c.confkey=ARRAY[(select attnum from pg_attribute where attrelid='public.teams'::regclass and attname='team_name' and not attisdropped)]::smallint[]`)).rows;
  const initialFk=await teamFk();
  assert.equal(initialFk.length,1,'Expected exactly one synthetic KPI Team-name foreign key');
  console.log(JSON.stringify({phase:'synthetic-unmodified-foreign-key',constraint:initialFk[0]}));

  const readTeam=async()=>(await db.admin.query('select team_name,team_id from public.teams where team_id=$1',[diagnosticTeam])).rows;
  const readKpi=async()=>(await db.admin.query('select id,team,team_id from public.kpis where id=101')).rows;
  const snapshot=async()=>({team:await readTeam(),kpi:await readKpi(),evidence:await evidence(),gate:await gate()});
  const before=await snapshot();
  assert.deepEqual(before.team,[{team_name:oldName,team_id:diagnosticTeam}]);
  assert.deepEqual(before.kpi,[{id:'101',team:oldName,team_id:diagnosticTeam}]);
  assert.deepEqual(before.gate,[{value:'true'}]);
  let outcome='renamed';
  try{
   const changed=await db.admin.query('update public.teams set team_name=$1 where team_id=$2 returning team_name,team_id',[newName,diagnosticTeam]);
   assert.deepEqual(changed.rows,[{team_name:newName,team_id:diagnosticTeam}]);
  }catch(error){
   const pgError=error as {code?:string;constraint?:string};
   if(pgError.code!=='23503'||pgError.constraint!==initialFk[0].conname)throw error;
   outcome='foreign-key-rejected';
  }
  const after=await snapshot();
  if(outcome==='renamed'){
   assert.deepEqual(after.team,[{team_name:newName,team_id:diagnosticTeam}]);
   assert.deepEqual(after.kpi,[{id:'101',team:newName,team_id:diagnosticTeam}]);
  }else{
   assert.deepEqual(after.team,before.team);
   assert.deepEqual(after.kpi,before.kpi);
  }
  assert.deepEqual(after.evidence,before.evidence);
  assert.deepEqual(after.gate,[{value:'true'}]);
  console.log(JSON.stringify({phase:'synthetic-unmodified-privileged-team-change',identity:'privileged fixture admin',outcome,before,after,securityPass:false}));

  if(outcome==='foreign-key-rejected'){
   assert.equal(initialFk[0].confupdtype,'a','The rejected fixture FK must use NO ACTION on update');
   // Replace only the identified synthetic FK, in this disposable database.
   // The historical migration uses ON UPDATE CASCADE and ON DELETE RESTRICT.
   const constraintName=String(initialFk[0].conname);
   const quotedName='"'+constraintName.replace(/"/g,'""')+'"';
   const adaptationBefore=await snapshot();
   assert.deepEqual(adaptationBefore.gate,[{value:'true'}]);
   await db.admin.query('begin');
   try{
    await db.admin.query(`alter table public.kpis drop constraint ${quotedName}`);
    await db.admin.query(`alter table public.kpis add constraint ${quotedName} foreign key (team) references public.teams(team_name) on update cascade on delete restrict`);
    await db.admin.query('commit');
   }catch(error){await db.admin.query('rollback');throw error;}
   const adaptedFk=await teamFk();
   assert.equal(adaptedFk.length,1);
   assert.equal(adaptedFk[0].conname,constraintName);
   assert.equal(adaptedFk[0].confupdtype,'c');
   assert.equal(adaptedFk[0].confdeltype,'r');
   assert.deepEqual(await snapshot(),adaptationBefore);
   console.log(JSON.stringify({phase:'disposable-fixture-schema-adaptation',before:initialFk[0],after:adaptedFk[0],note:'Historical-source FK variant; not evidence of deployed schema'}));

   const retryBefore=await snapshot();
   assert.deepEqual(retryBefore.gate,[{value:'true'}]);
   const changed=await db.admin.query('update public.teams set team_name=$1 where team_id=$2 returning team_name,team_id',[newName,diagnosticTeam]);
   assert.deepEqual(changed.rows,[{team_name:newName,team_id:diagnosticTeam}]);
   const retryAfter=await snapshot();
   assert.deepEqual(retryAfter.team,[{team_name:newName,team_id:diagnosticTeam}]);
   assert.deepEqual(retryAfter.kpi,[{id:'101',team:newName,team_id:diagnosticTeam}]);
   assert.deepEqual(retryAfter.evidence,retryBefore.evidence);
   assert.deepEqual(retryAfter.gate,[{value:'true'}]);
   console.log(JSON.stringify({phase:'synthetic-adapted-privileged-team-change',identity:'privileged fixture admin',kpiChanged:true,before:retryBefore,after:retryAfter,possibleIndirectWriters:['security-definer Team trigger','foreign-key cascade'],securityPass:false}));
  }
 }finally{await db.close();}
});
