import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,envelope,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {recordLogin} from '../server/login-history.ts';
import {PostgresStateStore,writePmState} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {PostgresKpiStore} from '../server/kpi-store.ts';
import {KpiService,versioned} from '../server/kpi-protocol.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import {BauService} from '../server/bau-service.ts';
import {PostgresBauStore} from '../server/bau-postgres.ts';

const scope='synthetic-malformed-gate',team='MASTER_ORDER_ALLOCATION',at='2026-10-09T03:00:00Z';
const kpiRow={id:101,name:'Synthetic KPI',owner:'alice',team:'MASTER&ORDER ALLOCATION',team_id:team,workstream_id:null,
 department:'',target:10,actual:1,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',remark:'',smart:{},sort_order:1,rating_grade:3,rating_criteria:{}};
const period=(requestId:string,id:string,month:string,definitionVersion:number)=>({requestId,command:{type:'CREATE_KPI_CYCLE',id,teamId:team,
 periodSchemeId:'synthetic-monthly',month,manifest:[{kpiId:101,definitionVersion,title:'Synthetic KPI',unit:'%',aggregation:'SUM',
  direction:'HIGHER_IS_BETTER',target:'10',weightBps:10000,editorIds:['alice'],slots:[{inputKey:'monthly',required:true,sourceContract:'synthetic-source'}]}]}});
const template={id:'synthetic-gate-bau',teamId:team,ownerId:'alice',task:{title:'Synthetic routine',description:'',workstream:'MASTER_DATA',
 projectId:'',ownerId:'alice',priority:'NORMAL' as const,estimatedHours:2,requiresReview:false},
 rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},dueRule:{kind:'CALENDAR_DAYS',offset:4}};

test('malformed maintenance documents deny cooperative writes and preserve committed replay',{timeout:180000},async()=>{
 const db=await postgresFixture();
 try{
  await db.admin.query(`grant pm_workspace_writer to ${new URL(db.runtimeUrl).username}`);
  await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic malformed gate')",[scope]);
  const state=materializeCurrent(fixture());
  state.members.forEach(row=>{row.email=row.id+'@example.invalid';row.googleSub='synthetic-'+row.id;});
  state.access={workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
   teamMemberships:[{id:'tm-alice',memberId:'alice',teamId:team,role:'TEAM_MEMBER',active:true,version:1,source:'MANUAL',createdAt:NOW,updatedAt:NOW}],
   projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
  const empty={...structuredClone(state),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
  await db.admin.query('begin');try{await writePmState(db.admin,scope,empty,state);await db.admin.query('commit');}
  catch(error){await db.admin.query('rollback');throw error;}
  await db.admin.query("insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria) values(101,'Synthetic KPI','alice','MASTER&ORDER ALLOCATION','MASTER_ORDER_ALLOCATION','',10,0,'%','2026-01-01','2026-12-31','','{}'::json,1,3,'{}'::json)");
  const pgState=Object.assign(Object.create(PostgresStateStore.prototype),{scope,pool:db.pool,active:null}) as PostgresStateStore;
  const repo=new Repository(pgState),kpiStore=Object.assign(Object.create(PostgresKpiStore.prototype),{scope,pool:db.pool}) as PostgresKpiStore;
  const classic=new KpiService(kpiStore),periods=new KpiPeriodService(new PostgresKpiPeriodStore(db.pool,scope));
  const bau=new BauService(new PostgresBauStore(db.pool,scope),'synthetic-bau-signature-secret-long-enough');
  const actor={id:'pm',name:'pm',role:'PM',admin:true};
  const taskOriginal=envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Synthetic committed Task'}},'gate-task-original');
  const taskResult=await repo.transact(input=>applyCommand(input,'alice',taskOriginal,NOW));
  const periodOriginal=period('gate-period-original','gate-cycle-original','2026-10',1);
  const periodResult=await periods.execute('pm',periodOriginal,at);
  const initial=(await kpiStore.get([101]))[0],classicOriginal={requestId:'gate-classic-original',command:{type:'save',rows:[kpiRow],expected:{101:versioned(initial).revision}}};
  const classicResult=await classic.execute(actor,classicOriginal);
  await bau.saveSchedule('pm','gate-bau-create',template,at);
  const bauOriginal={requestId:'gate-bau-original',command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:template.id,version:1,status:'ACTIVE'}};
  const bauResult=await bau.executeBound('pm',bauOriginal,at);
  const taskFresh=(id:string)=>envelope({type:'UPDATE_TASK',id:'task1',version:2,patch:{title:'Synthetic fresh Task'}},id);
  const periodFresh=(id:string)=>period(id,'gate-cycle-fresh','2026-11',2);
  const classicFresh=(id:string)=>({requestId:id,command:{type:'save',rows:[{...kpiRow,actual:2}],expected:{101:classicResult[0].revision}}});
  const bauFresh=(id:string)=>({requestId:id,command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:template.id,version:2,status:'PAUSED'}});
  const snapshot=async()=>{
   const output:Record<string,unknown[]>={};
   for(const table of ['pm_tasks','pm_members','pm_member_logins','request_receipts','activity_events','pm_event_requests',
    'bau_schedules','bau_schedule_versions','bau_occurrences','bau_receipts','kpi_period_cycles','kpi_period_measurements','kpi_period_publications','kpi_period_receipts','kpi_period_audit']){
    output[table]=(await db.admin.query(`select to_jsonb(r) as row from pm_workspace.${table} r where scope=$1 order by to_jsonb(r)::text`,[scope])).rows.map(row=>row.row);
   }
   for(const table of ['kpi_receipts','kpi_audit'])output[table]=(await db.admin.query(`select to_jsonb(r) as row from pm_workspace.${table} r order by to_jsonb(r)::text`)).rows.map(row=>row.row);
   output.kpis=(await db.admin.query('select to_jsonb(r) as row from public.kpis r order by id')).rows.map(row=>row.row);
   return output;
  };
  const setGate=async(value:unknown,missing=false)=>{
   if(missing)await db.admin.query("delete from pm_workspace.kpi_documents where kind='system' and id='writes'");
   else await db.admin.query("insert into pm_workspace.kpi_documents(kind,id,body) values('system','writes',$1::jsonb) on conflict(kind,id) do update set body=excluded.body",[JSON.stringify(value)]);
  };
  const replay=async()=>{
   assert.deepEqual(await repo.transact(input=>applyCommand(input,'alice',taskOriginal,NOW)),taskResult);
   assert.deepEqual(await classic.execute(actor,classicOriginal),classicResult);
   assert.deepEqual(await periods.execute('pm',periodOriginal,at),periodResult);
   assert.deepEqual(await bau.executeBound('pm',bauOriginal,at),bauResult);
  };
  const denyFresh=async(index:string)=>{
   await assert.rejects(repo.transact(input=>applyCommand(input,'alice',taskFresh('gate-task-'+index),NOW)),{code:'READ_ONLY'});
   await assert.rejects(classic.execute(actor,classicFresh('gate-classic-'+index)),{code:'READ_ONLY'});
   await assert.rejects(periods.execute('pm',periodFresh('gate-period-'+index),at),{code:'READ_ONLY'});
   await assert.rejects(bau.executeBound('pm',bauFresh('gate-bau-'+index),at),{code:'READ_ONLY'});
  };
  // Exercise a held KPI lane with a writable workspace and real stored receipts.
  const kpiGate = "update pm_workspace.kpi_documents set body=$1 where kind='system' and id='kpi-writes'";
  const rejectedClassic={...classicOriginal,requestId:'rejected-classic-before-hold'};
  const rejectedPeriod={...periodOriginal,requestId:'rejected-period-before-hold'};
  await assert.rejects(classic.execute(actor,rejectedClassic),{code:'KPI_CONFLICT'});
  await assert.rejects(periods.execute('pm',rejectedPeriod,at),{code:'CONFLICT'});
  for(const value of [{readOnly:true},{readOnly:'false'}]){
   assert.equal((await db.admin.query(kpiGate,[value])).rowCount,1);
   const before=await snapshot();
   await replay();
   await assert.rejects(classic.execute(actor,rejectedClassic),{code:'KPI_CONFLICT'});
   await assert.rejects(periods.execute('pm',rejectedPeriod,at),{code:'CONFLICT'});
   await assert.rejects(classic.execute(actor,classicFresh('held-classic')), {code:'READ_ONLY'});
   await assert.rejects(periods.execute('pm',periodFresh('held-period'),at), {code:'READ_ONLY'});
   assert.equal((await classic.outcome(actor,classicOriginal.requestId)).status,'completed');
   assert.equal((await periods.outcome('pm',periodOriginal.requestId)).status,'completed');
   assert.equal((await kpiStore.get([101]))[0].actual,1);
   assert.deepEqual(await snapshot(),before);
  }
  await db.admin.query(kpiGate,[{readOnly:true}]);
  const otherTemplate={...template,id:'selective-hold-bau'};
  assert.deepEqual(await bau.saveSchedule('pm','selective-bau-continues',otherTemplate,at),{id:otherTemplate.id,version:1});
  await assert.rejects(db.pool.query('update public.kpis set actual=2 where id=101'),{code:'55000'});
  await assert.rejects(db.pool.query('update pm_workspace.kpi_period_cycles set version=version+1 where scope=$1',[scope]),{code:'55000'});
  assert.equal((await db.admin.query(kpiGate,[{readOnly:false}])).rowCount,1);
  await setGate({readOnly:true});
  await repo.transact(input=>recordLogin(input,input.members.find(row=>row.id==='alice')!,NOW));
  const closed=await snapshot();await replay();await denyFresh('closed');assert.deepEqual(await snapshot(),closed);
  const invalid:unknown[]=[null,[],false,0,'',{}, {readOnly:null},{readOnly:0},{readOnly:''},{readOnly:'false'}];
  for(const [index,value] of invalid.entries()){
   await setGate(value);const before=await snapshot();await replay();await denyFresh('bad'+index);
   await assert.rejects(repo.transact(input=>recordLogin(input,input.members.find(row=>row.id==='alice')!,NOW)),{code:'READ_ONLY'});
   assert.deepEqual(await snapshot(),before,'No business, login, receipt or audit changes for malformed gate '+index);
  }
  await setGate(null,true);const missing=await snapshot();await replay();await denyFresh('missing');
  await assert.rejects(repo.transact(input=>recordLogin(input,input.members.find(row=>row.id==='alice')!,NOW)),{code:'READ_ONLY'});
  assert.deepEqual(await snapshot(),missing,'Missing gate cannot create effects');
  await setGate({readOnly:false});
  assert.equal((await repo.transact(input=>applyCommand(input,'alice',taskFresh('gate-task-open'),NOW))).version,3);
  assert.deepEqual(await periods.execute('pm',periodFresh('gate-period-open'),at),{id:'gate-cycle-fresh',version:1});
  assert.equal((await classic.execute(actor,classicFresh('gate-classic-open')))[0].actual,2);
  assert.deepEqual(await bau.executeBound('pm',bauFresh('gate-bau-open'),at),{id:template.id,version:3});
 }finally{await db.close();}
});
