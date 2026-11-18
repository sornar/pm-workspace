import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {readPmState,writePmState} from '../server/postgres-state.ts';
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
  }), (error: unknown) => {
   assert.ok(error instanceof Error && 'outcome' in error);
   assert.equal(error.outcome, 'uncertain');
   const diagnostics = Object.getOwnPropertyDescriptor(error, 'transactionErrors');
   assert.equal(diagnostics?.enumerable, false);
   assert.equal(diagnostics?.value?.[0]?.code, '23503');
   return true;
  });
  const afterFailure=await readPmState(f.admin,scope);
  assert.equal(afterFailure.tasks.length,beforeCount);
  assert.equal(afterFailure.activity.some(row=>row.requestId==='bau-pg-storage-failure'),false);
  assert.equal((await f.admin.query('select count(*)::int as n from pm_workspace.bau_occurrences where scope=$1',[scope])).rows[0].n,0);
  assert.equal((await service.confirm('alice',{requestId:'bau-pg-after-rollback',scheduleId:'weekly-maintenance',expectedVersion:2,
    previewToken:preview.token,selected:['2026-10-19']},now)).length,1);
 }finally{await f.close();}
});
