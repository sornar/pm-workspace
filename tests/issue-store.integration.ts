import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {PRIVATE_DOCUMENTS,receiptResult} from '../src/domain/private-records.ts';
import {issueView} from '../src/domain/issues.ts';
import {PostgresStateStore,writePmState,writePmAudit,readPmState} from '../server/postgres-state.ts';
import {fixture,NOW} from './fixtures.ts';

test('issue documents have private grants and native workspace guards, with replay-compatible audit',async()=>{
 const f=await postgresFixture({restrictedMigration:'20261219000100_issue_release_center.sql'});
 try{
  const tables=Object.values(PRIVATE_DOCUMENTS);
  assert.equal(tables.length,12);
  for(const table of tables){
   const name='pm_workspace.pm_'+table;
   const {rows}=await f.admin.query(`select c.relrowsecurity, l.lane_mode,
    has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') as exposed,
    has_table_privilege('pm_workspace_writer',c.oid,'DELETE') as removable,
    has_table_privilege('pm_cutover_owner',c.oid,'TRIGGER') as temporary,
    (select count(*)::int from pg_trigger t where t.tgrelid=c.oid and t.tgenabled='A' and t.tgname in ('pm_cutover_effect','pm_cutover_truncate')) as guards
    from pg_class c join pm_cutover.native_target_lanes() l on c.oid=l.target where c.oid=$1::regclass`,[name]);
   assert.deepEqual(rows,[{relrowsecurity:true,lane_mode:'workspace',exposed:false,removable:false,temporary:false,guards:2}],name);
  }
  const login=new URL(f.runtimeUrl).username;
  assert.match(login,/^pm_test_[a-f0-9]+$/);
  await f.admin.query('grant pm_workspace_writer to '+login);
  const db=await f.pool.connect();
  try{
   const initial=materializeCurrent(fixture()),scope='issue-test';
   const first=applyCommand(initial,'pm',{requestId:'public_edit_one',command:{type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'First edit'}}},NOW);
   const report=applyCommand(first.state,'alice',{requestId:'file_a_report',command:{type:'issue.create',issueType:'BUG',severity:'MODERATE',confidential:true,title:'Release issue',description:'Example'}},NOW);
   const {state}=applyCommand(report.state,'pm',{requestId:'public_edit_two',command:{type:'UPDATE_TASK',id:'task1',version:2,patch:{title:'Second edit'}}},NOW);
   await db.query('begin');
   await writePmState(db,scope,{...initial,current:[],members:[],tasks:[]},state);
   await writePmAudit(db,scope,state.activity);
   await db.query('commit');
   const saved=await readPmState(db,scope);
   assert.equal(issueView(saved,saved.members.find(m=>m.id==='alice')!,NOW).issues[0].title,'Release issue');
   const event=report.state.activity.at(-1)!;
   assert.deepEqual(saved.activity.map(row=>row.requestId),['public_edit_one','public_edit_two']);
   assert.equal(event.action,'PRIVATE_UPDATE');
   assert.ok(!saved.activity.some(row=>row.id===event.id));
   for(const [table,column] of [['activity_events','id'],['pm_event_requests','event_id']]){
    assert.equal((await db.query(`select 1 from pm_workspace.${table} where scope=$1 and ${column}=$2`,[scope,event.id])).rowCount,0);
   }
   const store=new PostgresStateStore('postgresql://fixture:fixture@fixture.supabase.co/postgres',scope,f.pool);
   await store.withWriter(async()=>{
    assert.equal(await store.receipt('bob',event.requestId),null);
    const receipt=await store.receipt('alice',event.requestId);
    assert.equal(receipt?.requestHash,event.requestHash);
    assert.deepEqual(receiptResult(receipt!.result),report.result);
    assert.deepEqual(receipt!.result,{...event.result,privateAudit:{id:event.id,action:event.action,createdAt:event.createdAt}});
   });
   await writePmAudit(db,scope,[event]);
   await assert.rejects(writePmAudit(db,scope,[{...event,id:'changed'}]),{code:'CONTROL_CONFLICT'});
   await assert.rejects(writePmAudit(db,scope,[{...event,requestId:''}]),{code:'CONTROL_CONFLICT'});
   assert.equal((await readPmState(db,'another-scope')).current?.length,0);
  }finally{db.release();}
 }finally{await f.close();}
});
