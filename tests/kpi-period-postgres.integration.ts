import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';

const at='2026-10-09T03:00:00Z';
const manifest=()=>[{kpiId:101,definitionVersion:1,title:'Quality',unit:'%',aggregation:'RATIO_OF_SUMS',
  direction:'HIGHER_IS_BETTER',target:'99.5',weightBps:10000,editorIds:['alice'],
  slots:[{inputKey:'monthly',required:true,sourceContract:'certified-monthly',
    coverage:{start:'2026-10-01',endExclusive:'2026-11-01'}}]}];
const create=(rid='pg-create-001')=>({requestId:rid,command:{type:'CREATE_KPI_CYCLE',id:'cycle-2026-10',
  teamId:'MASTER_ORDER_ALLOCATION',periodSchemeId:'monthly-team',month:'2026-10',manifest:manifest()}});
const save=(version:number,rid:string)=>({requestId:rid,cycleId:'cycle-2026-10',
  command:{type:'SAVE_KPI_MEASUREMENT',version,kpiId:101,
    observation:{inputKey:'monthly',sourceKey:'summary-oct',numerator:'99',denominator:'100',
      coverage:{start:'2026-10-01',endExclusive:'2026-11-01'}},
    evidence:{reference:'fixture:oct',contentHash:'a'.repeat(64)},attested:true,reason:''}});
async function seed(db: Awaited<ReturnType<typeof postgresFixture>>) {
  for (const [idx,id,role] of [['0','pm','PM'],['1','alice','MEMBER'],['2','reviewer','MEMBER'],['3','bob','MEMBER']] as const) {
    await db.admin.query('insert into pm_workspace.pm_members(scope,position,"id","name","email","googleSub","role","active","version","createdAt") values($1,$2,$3,$3,$4,$5,$6,true,1,$7)',
      ['test-scope',Number(idx),id,id+'@example.com','sub-'+id,role,at]);
  }
  for(const [id,team,role] of [['pm','MASTER_ORDER_ALLOCATION','TEAM_PM'],['alice','MASTER_ORDER_ALLOCATION','TEAM_MEMBER'],
    ['reviewer','MASTER_ORDER_ALLOCATION','TEAM_PM'],['bob','DEMAND_SUPPLY','TEAM_MEMBER']] as const){
    await db.admin.query('insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values($1,$2,$3,$4,$5,true,1,$6,$6,$7)',
      ['test-scope','membership-'+id,id,team,role,at,'MANUAL']);
  }
  await db.admin.query('insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values($1,$2,1,$3,$4)',
    ['test-scope','ENFORCED',at,'pm']);
  await db.admin.query("insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria) values(101,'Quality','alice','MASTER&ORDER ALLOCATION','MASTER_ORDER_ALLOCATION','',99.5,0,'%','2026-01-01','2026-12-31','', '{}'::json,1,3, '{}'::json)");
}
test('G5 KP1 migration grants scoped SELECT authority without making legacy identity tables public',async()=>{
  const db=await postgresFixture();
  try{
    for(const table of ['pm_members','pm_workspace_roles','pm_team_memberships','pm_project_teams','pm_access_cutover']){
      const name='pm_workspace.'+table;
      const privileges=await db.admin.query(
        'select has_table_privilege($1,$2,$3) as server_read,has_table_privilege($4,$2,$3) as anon_read,(select relrowsecurity from pg_class where oid=$2::regclass) as rls_enabled',
        ['pm_kpi_server',name,'SELECT','anon']);
      assert.deepEqual(privileges.rows[0],{server_read:true,anon_read:false,rls_enabled:true},name);
    }
    // Negative control: a missing grant must be observable before any production release.
    await db.admin.query('revoke select on pm_workspace.pm_members from pm_kpi_server');
    const missing=await db.admin.query("select has_table_privilege('pm_kpi_server','pm_workspace.pm_members','SELECT') as server_read");
    assert.equal(missing.rows[0].server_read,false);
  }finally{await db.close();}
});
test('KP1 SQL: private migration, authoritative actor, replay, append-only facts and legacy update isolation',async()=>{
  const db=await postgresFixture();
  try{
    await seed(db);
    const privileges=await db.admin.query("select has_table_privilege('anon','pm_workspace.kpi_period_cycles','SELECT') as anon_read,has_table_privilege('authenticated','pm_workspace.kpi_period_cycles','INSERT') as auth_write");
    assert.deepEqual(privileges.rows[0],{anon_read:false,auth_write:false});
    const service=new KpiPeriodService(new PostgresKpiPeriodStore(db.pool,'test-scope'));
    const first=await service.execute('pm',create(),at);
    assert.equal(first.version,1);
    assert.deepEqual(await service.execute('pm',create(),at),first);
    await assert.rejects(service.detail('bob','cycle-2026-10'),/FORBIDDEN/);
    const outcome=await service.outcome('pm','pg-create-001');
    assert.deepEqual(outcome,{status:'completed',result:first});
    const data=await service.execute('alice',save(1,'pg-save-001'),at);
    assert.equal(data.version,2);
    assert.deepEqual(await service.execute('alice',save(1,'pg-save-001'),at),data);
    const measurementCount=await db.admin.query('select count(*)::int as count from pm_workspace.kpi_period_measurements where scope=$1',['test-scope']);
    assert.equal(measurementCount.rows[0].count,1);
    await db.admin.query('update public.kpis set actual=10 where id=101');
    assert.equal((await service.detail('alice','cycle-2026-10')).measurements.length,1);
    const history=await db.admin.query('select count(*)::int as count from pm_workspace.kpi_period_audit where scope=$1',['test-scope']);
    assert.equal(history.rows[0].count,2);
    await db.admin.query('update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id=$2',['test-scope','pm']);
    await assert.rejects(service.outcome('pm','pg-create-001'),/FORBIDDEN/);
  }finally{await db.close();}
});
test('KP1 SQL: concurrent stale writes and a thrown transaction leave no phantom cycle/receipt',async()=>{
  const db=await postgresFixture();
  try{
    await seed(db);
    const store=new PostgresKpiPeriodStore(db.pool,'test-scope'),svc=new KpiPeriodService(store);
    await svc.execute('pm',create(),at);
    const outcomes=await Promise.allSettled([svc.execute('alice',save(1,'pg-concur-a'),at),
      svc.execute('alice',save(1,'pg-concur-b'),at)]);
    assert.deepEqual(outcomes.map(x=>x.status).sort(),['fulfilled','rejected']);
    assert.equal((await svc.detail('alice','cycle-2026-10')).measurements.length,1);
    await assert.rejects(store.transaction('test-scope',async tx=>{
      const row=await tx.readCycle('cycle-2026-10');
      assert.ok(row);
      row.version=3;
      await tx.writeCycle(row);
      throw new Error('TEST_FORCE_ROLLBACK');
    }),/TEST_FORCE_ROLLBACK/);
    assert.equal((await svc.detail('alice','cycle-2026-10')).version,2);
  }finally{await db.close();}
});

test('KP1 SQL: bounded creation catalog and private editor preserve source targets and current authority',async()=>{
  const db=await postgresFixture();
  try{
    await seed(db);
    await db.admin.query(`insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria)
      values(102,'Second quality','reviewer','MASTER&ORDER ALLOCATION','MASTER_ORDER_ALLOCATION','',99.5,0,'%','2026-01-01','2026-12-31','PRIVATE_SECOND_SOURCE','{}',2,3,'{}'),
      (202,'HIDDEN CATALOG','bob','DEMAND&SUPPLY','DEMAND_SUPPLY','',99.5,0,'%','2026-01-01','2026-12-31','HIDDEN_SOURCE','{}',3,3,'{}')`);
    const store=new PostgresKpiPeriodStore(db.pool,'test-scope'),svc=new KpiPeriodService(store);
    const first=await svc.catalog('pm',{teamId:'MASTER_ORDER_ALLOCATION',limit:1},'sub-pm');
    assert.equal(first.total,2);assert.deepEqual(first.items.map(row=>row.id),[101]);
    assert.deepEqual((await svc.catalog('pm',{teamId:'MASTER_ORDER_ALLOCATION',limit:1,offset:1},'sub-pm')).items.map(row=>row.id),[102]);
    const empty=await svc.catalog('pm',{teamId:'MASTER_ORDER_ALLOCATION',limit:1,offset:99},'sub-pm');
    assert.equal(empty.total,2);assert.deepEqual(empty.items,[]);
    assert.deepEqual(first.members.map(row=>row.id),['alice','pm','reviewer']);
    for(const ref of first.members)assert.deepEqual(Object.keys(ref).sort(),['id','name']);
    assert.doesNotMatch(JSON.stringify(first),/HIDDEN|PRIVATE|googleSub|example.com/);
    await assert.rejects(svc.catalog('pm',{teamId:'DEMAND_SUPPLY'},'sub-pm'),{code:'FORBIDDEN'});
    await assert.rejects(svc.catalog('alice',{teamId:'MASTER_ORDER_ALLOCATION'},'sub-alice'),{code:'FORBIDDEN'});
    const input=create('pg-editor-create');
    input.command.manifest=[{...manifest()[0],weightBps:5000},{...manifest()[0],kpiId:102,title:'Second quality',weightBps:5000,editorIds:['reviewer']}]
      .map(row=>({...row,sourceTarget:row.target,target:'89'}));
    await svc.execute('pm',input,at,'sub-pm');
    await svc.execute('alice',save(1,'pg-editor-save'),at,'sub-alice');
    const editor=await svc.editor('alice','cycle-2026-10','sub-alice',at);
    assert.deepEqual(editor.rows.map(row=>row.kpiId),[101]);
    assert.equal(editor.rows[0].sourceTarget,'99.5');assert.equal(editor.rows[0].target,'89');
    assert.equal(editor.rows[0].slots[0].measurement?.observation.numerator,'99');
    assert.doesNotMatch(JSON.stringify(editor),/Second quality|PRIVATE|googleSub|sub-alice/);
    assert.equal((await db.admin.query('select target::text as target from public.kpis where id=101')).rows[0].target,'99.5');
    const reopened=new KpiPeriodService(new PostgresKpiPeriodStore(db.pool,'test-scope'));
    assert.deepEqual((await reopened.editor('alice','cycle-2026-10','sub-alice',at)).rows,editor.rows);
    await assert.rejects(reopened.editor('alice','cycle-2026-10','wrong-subject',at),{code:'FORBIDDEN'});
    await db.admin.query('update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id=$2',['test-scope','alice']);
    await assert.rejects(reopened.editor('alice','cycle-2026-10','sub-alice',at),{code:'FORBIDDEN'});
  }finally{await db.close();}
});
