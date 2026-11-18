import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from 'pg';
import {PostgresKpiStore,validateKpiRows} from '../server/kpi-store.ts';
import {KpiService} from '../server/kpi-protocol.ts';
import {postgresFixture} from './support/postgres-fixture.ts';
import {hasKpiDiagnostic,snapshotKpiLedger} from './support/kpi-postgres-diagnostics.ts';
const row=validateKpiRows([{id:10,name:'Original',owner:'Owner',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:0,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}}])[0];
const actor={id:'pm',name:'PM',role:'PM'};
test('real PostgreSQL adapter, RLS and Team/Workstream transaction enforcement',async t=>{
 const f=await postgresFixture();
 // Inject only the test connection transport; production URL validation and adapter SQL stay intact.
 const store=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','test-scope',f.pool),service=new KpiService(store);
 try{
  await t.test('runtime role cannot alter teams or call the trigger function',async()=>{
   const flags=(await f.pool.query('select rolsuper,rolbypassrls from pg_roles where rolname=current_user')).rows[0];assert.equal(flags.rolsuper,false);assert.equal(flags.rolbypassrls,false);
   await assert.rejects(f.pool.query("update public.teams set is_active=true"),/permission denied/);
   assert.equal((await f.pool.query("select has_function_privilege(current_user,'pm_workspace.enforce_kpi_active_team()','execute') as allowed")).rows[0].allowed,false);
  });
  await t.test('active saves succeed; inactive/missing rejected; direct DML protected',async()=>{
   await store.transaction(tx=>tx.put([row]));
   await assert.rejects(service.execute(actor,{requestId:'inactive-direct-command',command:{type:'save',rows:[{...row,id:12,team:'Inactive',team_id:'INACTIVE'}],expected:{12:null}}}),/Choose an active KPI team/);
   for(const invalid of [{team:'Inactive',team_id:'INACTIVE'},{team:'Missing',team_id:'MISSING'}])await assert.rejects(store.transaction(tx=>tx.put([{...row,id:11,...invalid}])),/Choose an active KPI team/);
   await assert.rejects(f.pool.query("update public.kpis set team='Inactive',team_id='INACTIVE' where id=10"),{code:'23514',constraint:'kpi_active_team'});
  });
  await t.test('same-Team Workstream succeeds and cross-Team Workstream is rejected in app and direct DML',async()=>{
   await store.transaction(tx=>tx.put([{...row,id:13,workstream_id:'MASTER_DATA'}]));
   await assert.rejects(store.transaction(tx=>tx.put([{...row,id:14,team:'DATA&REPORT',team_id:'DATA_REPORT',workstream_id:'MASTER_DATA'}])),/same Team/);
   await assert.rejects(f.pool.query("update public.kpis set team='DATA&REPORT',team_id='DATA_REPORT' where id=13"),{code:'23514',constraint:'kpi_workstream_team'});
   await store.transaction(tx=>tx.drop([13]));
  });
  await t.test('Team-scoped list filters before offset pagination',async()=>{
   const hidden=Array.from({length:500},(_,index)=>({...row,id:10000+index,sort_order:1000+index}));
   const visible={...row,id:11000,team:'DATA&REPORT',team_id:'DATA_REPORT',sort_order:2000};
   try{
    await store.transaction(tx=>tx.put([...hidden,visible]));
    const page=await store.list(500,0,new Set(['DATA_REPORT']));
    assert.deepEqual(page.map(item=>item.id),[11000]);
   }finally{
    await store.transaction(tx=>tx.drop([...hidden.map(item=>item.id),visible.id]));
   }
  });
  await t.test('historical inactive rows readable/deletable; moves to active allowed',async()=>{
   await f.admin.query("update public.teams set is_active=false where team_id='MASTER_ORDER_ALLOCATION'");
   assert.equal((await store.list(20,0)).length,1);
   await assert.rejects(store.transaction(tx=>tx.put([{...row,actual:20}])),/active KPI team/);
   await store.transaction(tx=>tx.put([{...row,team:'DATA&REPORT',team_id:'DATA_REPORT'}]));
   await f.admin.query("update public.teams set is_active=false where team_id='DATA_REPORT'");
   await store.transaction(tx=>tx.drop([10]));assert.equal((await store.list(20,0)).length,0);
   await f.admin.query("update public.teams set is_active=true where team_id in ('MASTER_ORDER_ALLOCATION','DATA_REPORT')");
  });
  await t.test('preview deactivate produces durable partial success with no duplicate audit',async()=>{
   const {id:_,...fields}=row;
   const preview=await service.execute(actor,{requestId:'preview-00001',command:{type:'previewImport',rows:[{fields},{fields:{...fields,team:'DATA&REPORT',team_id:'DATA_REPORT'}}]}});
   await f.admin.query("update public.teams set is_active=false where team_id='MASTER_ORDER_ALLOCATION'");
   const failed={requestId:'apply-failed-0001',command:{type:'applyImportRow',importId:preview.id,index:0}};
   const result=await service.execute(actor,failed);assert.equal(result.status,'failed');assert.deepEqual(await service.execute(actor,failed),result);
   const saved={requestId:'apply-saved-00001',command:{type:'applyImportRow',importId:preview.id,index:1}};
   const success=await service.execute(actor,saved);assert.equal(success.status,'created');assert.deepEqual(await service.execute(actor,saved),success);
   assert.equal((await service.read('audit')).filter(e=>e.action==='IMPORT_CREATE').length,1);
   await f.admin.query("update public.teams set is_active=true where team_id='MASTER_ORDER_ALLOCATION'");
  });
  await t.test('row lock blocks deactivate until successful write commits',async()=>{
   const admin=new Client({connectionString:f.adminUrl,ssl:false});await admin.connect();
   const pid=(await admin.query('select pg_backend_pid() as pid')).rows[0].pid;
   let unblock!:()=>void;const gate=new Promise<void>(resolve=>{unblock=resolve;});let entered!:()=>void;const locked=new Promise<void>(resolve=>{entered=resolve;});
   const write=store.transaction(async tx=>{await tx.put([{...row,id:20}]);entered();await gate;});
   await Promise.race([locked,write]);
   const deactivate=admin.query("update public.teams set is_active=false where team_id='MASTER_ORDER_ALLOCATION'");
   try{await waitForLock(f.admin,pid);unblock();await write;await deactivate;}finally{unblock();await write.catch(()=>{});await admin.end();}
   await assert.rejects(store.transaction(tx=>tx.put([{...row,id:21}])),/active KPI team/);
  });
  await t.test('concurrent Team deactivation produces an uncertain constraint failure without partial effects',async()=>{
   await f.admin.query("update public.teams set is_active=true where team_id='DATA_REPORT'");
   const before=await snapshotKpiLedger(f.admin),blocker=(await f.admin.query('select pg_backend_pid() as pid')).rows[0].pid;
   await f.admin.query('begin');await f.admin.query("update public.teams set is_active=false where team_id='DATA_REPORT'");
   const outcome=store.transaction(tx=>tx.put([{...row,id:22,team:'DATA&REPORT',team_id:'DATA_REPORT'}]));void outcome.catch(()=>{});
   try{
    const until=Date.now()+4000;let blocked=false;
    while(Date.now()<until){await f.admin.query('select pg_stat_clear_snapshot()');blocked=(await f.admin.query("select 1 from pg_stat_activity a where a.application_name='pm-kpi-integration' and a.wait_event_type='Lock' and a.query like 'insert into public.kpis%' and $1=any(pg_blocking_pids(a.pid))",[blocker])).rowCount!>0;if(blocked)break;await new Promise(r=>setTimeout(r,20));}
    assert.equal(blocked,true);await f.admin.query('commit');
    await assert.rejects(outcome,(error:unknown)=>{
     assert.equal((error as {outcome?:unknown}).outcome,'uncertain');
     assert.equal(hasKpiDiagnostic(error,{code:'23514',constraint:'kpi_active_team'}),true);
     return true;
    });
    assert.equal((await f.admin.query("select is_active from public.teams where team_id='DATA_REPORT'")).rows[0].is_active,false);
    assert.deepEqual(await snapshotKpiLedger(f.admin),before);
   }finally{await f.admin.query('rollback');await outcome.catch(()=>{});}
  });
  await t.test('deactivate in progress wins: direct DML waits then rejects',async()=>{
   await f.admin.query("update public.teams set is_active=true where team_id='DATA_REPORT'");
   const writer=await f.pool.connect();
   try{
    await f.admin.query('begin');await f.admin.query("update public.teams set is_active=false where team_id='DATA_REPORT'");
    const pid=(await writer.query('select pg_backend_pid() as pid')).rows[0].pid;
    const update=assert.rejects(writer.query("update public.kpis set team='DATA&REPORT',team_id='DATA_REPORT' where id=20"),{code:'23514',constraint:'kpi_active_team'});
    await waitForLock(f.admin,pid);await f.admin.query('commit');await update;
   }finally{await f.admin.query('rollback');writer.release();}
  });
 }finally{await f.close();}
});
async function waitForLock(admin:Client,pid:number){
 const until=Date.now()+4000;
 while(Date.now()<until){await admin.query('select pg_stat_clear_snapshot()');const result=await admin.query("select wait_event_type from pg_stat_activity where pid=$1",[pid]);if(result.rows[0]?.wait_event_type==='Lock')return;await new Promise(resolve=>setTimeout(resolve,20));}
 assert.fail('Expected transaction to block on a real PostgreSQL lock');
}
