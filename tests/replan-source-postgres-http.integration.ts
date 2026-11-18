import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,task,envelope,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {emptyFteState,type State,type Command} from '../src/domain/model.ts';
import {applyCommand,commandHash} from '../src/domain/engine.ts';
import {planningData} from '../src/domain/planning-selectors.ts';
import {PostgresStateStore,writePmState} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';

const scope='synthetic-replan-source',projectId='synthetic-project',taskId='synthetic-task';

test('synthetic Replan uses a PostgreSQL writer transaction and bound HTTP receipt',{timeout:180000},async()=>{
 const db=await postgresFixture();let server:ReturnType<typeof createServer>|undefined;
 try{
  const login=new URL(db.runtimeUrl).username;assert.match(login,/^pm_test_[a-f0-9]+$/);
  await db.admin.query(`grant pm_workspace_writer to ${login}`);
  await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic-replan')",[scope]);
  const seed=fixture();seed.members.forEach(member=>{member.name=member.id+' [SIMULATED]';member.email=member.id+'@example.invalid';member.googleSub='synthetic-'+member.id;member.defaultWeeklyCapacityHours=40;});
  seed.projects=[{id:projectId,title:'Synthetic project',description:'',ownerId:'alice',startDate:'2026-09-14',dueDate:'2026-09-14',archived:false,version:2,createdAt:NOW,updatedAt:NOW}];
  seed.tasks=[task(taskId,'alice',{projectId,workType:'PROJECT',estimatedHours:8,dueDate:'2026-09-14'})];
  const state=materializeCurrent(seed),empty:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
  await db.admin.query('begin');try{await writePmState(db.admin,scope,empty,state);await db.admin.query('commit');}catch(error){await db.admin.query('rollback');throw error;}
  const makeStore=()=>Object.assign(Object.create(PostgresStateStore.prototype),{scope,pool:db.pool,active:null}) as PostgresStateStore;
  const store=makeStore(),repository=new Repository(store);

  await repository.transact(current=>applyCommand(current,'pm',envelope({type:'UPDATE_TASK',id:taskId,version:1,patch:{title:'Latest synthetic task'}},'synthetic-task-update'),NOW));
  await repository.transact(current=>applyCommand(current,'pm',envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:'2026-09-14',workType:'PROJECT',taskId,plannedHours:6},'synthetic-fte-update'),NOW));
  assert.equal((await repository.read()).projects[0].version,2);
  const command:Command={type:'CREATE_PROJECT_PLAN',projectId,title:'Reviewed synthetic project',startDate:'2026-09-14',ownerId:'alice',reviewedProjectVersion:2};
  const original=envelope(command,'synthetic-replan-pg');
  const result=await repository.transact(current=>applyCommand(current,'pm',original,NOW,undefined,{syntheticReplan:{allowProjectReplan:true}}));
  const loaded=await repository.read(),plan=planningData(loaded,'pm',true).plans.find(row=>row.id===result.id);
  assert.ok(plan);assert.equal(plan.projectVersion,2);assert.equal(plan.tasks[0].title,'Latest synthetic task');assert.equal(plan.allocations[0].hours,6);
  const receipt=await db.admin.query('select request_hash,result from pm_workspace.request_receipts where scope=$1 and actor_id=$2 and request_id=$3',[scope,'pm',original.requestId]);
  assert.equal(receipt.rowCount,1);assert.equal(receipt.rows[0].request_hash,commandHash(command));assert.deepEqual(receipt.rows[0].result,result);
  const audit=await db.admin.query('select r.request_hash,a.action from pm_workspace.pm_event_requests r join pm_workspace.activity_events a on a.scope=r.scope and a.id=r.event_id where r.scope=$1 and r.request_id=$2',[scope,original.requestId]);
  assert.equal(audit.rowCount,1);assert.equal(audit.rows[0].action,'CREATE_PROJECT_PLAN');assert.equal(audit.rows[0].request_hash,commandHash(command));

  const cfg={mode:'google' as const,origin:'http://127.0.0.1',secret:'synthetic-replan-http-secret-more-than-32-bytes',googleClientId:'synthetic',workspaceId:scope};
  const handler=createApiHandler(cfg,new Repository(makeStore()),undefined,undefined,undefined,{log:()=>{}});
  server=createServer((req,res)=>{void handler(req,res);});await new Promise<void>((resolve,reject)=>{server!.once('error',reject);server!.listen(0,'127.0.0.1',resolve);});
  cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const signed=issueSession(state.members.find(member=>member.id==='pm')!,cfg.secret);
  const post=async(path:string,body:unknown)=>{const response=await fetch(cfg.origin+path,{method:'POST',headers:{Origin:cfg.origin,Cookie:'pm_session='+signed.token,'Content-Type':'application/json','X-CSRF-Token':signed.claims.csrf},body:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
  const checked=await post('/api/replan/receipt',original);
  assert.equal(checked.status,200);assert.deepEqual(checked.body,{status:'completed',workspaceId:scope,actorId:'pm',requestId:original.requestId,commandHash:commandHash(command),result});
  const replay=await post('/api/commands',original);assert.equal(replay.status,200);assert.deepEqual(replay.body,{result});
  const conflict=await post('/api/commands',{...original,command:{...command,title:'Different'}});assert.equal(conflict.status,409);assert.equal(conflict.body.error.code,'IDEMPOTENCY_CONFLICT');
  const denied=await post('/api/commands',{...original,requestId:'synthetic-replan-new',command:{...command,startDate:'2099-01-01'}});assert.equal(denied.status,503);assert.equal(denied.body.error.code,'REPLAN_ADMISSION_UNAVAILABLE');

  const rollback=envelope(command,'synthetic-replan-rollback');
  await assert.rejects(store.withWriter(async()=>{const before=await store.load(),applied=applyCommand(before,'pm',rollback,NOW,undefined,{syntheticReplan:{allowProjectReplan:true}});await store.save(before,applied.state);throw Error('synthetic rollback');}),/synthetic rollback/);
  assert.equal((await db.admin.query('select 1 from pm_workspace.request_receipts where scope=$1 and request_id=$2',[scope,rollback.requestId])).rowCount,0);
  assert.equal((await db.admin.query('select 1 from pm_workspace.pm_event_requests where scope=$1 and request_id=$2',[scope,rollback.requestId])).rowCount,0);
  assert.equal(planningData(await repository.read(),'pm',true).plans.length,1);

  let release!:()=>void,announce!:()=>void;const ready=new Promise<void>(resolve=>{announce=resolve;});
  const heldRequest=envelope(command,'synthetic-replan-held');
  const held=store.withWriter(async()=>{const before=await store.load();announce();await new Promise<void>(resolve=>{release=resolve;});const applied=applyCommand(before,'pm',heldRequest,NOW,undefined,{syntheticReplan:{allowProjectReplan:true}});await store.save(before,applied.state);});
  await ready;
  try{
   const competing:Command[]=[
    {type:'UPDATE_PROJECT',id:projectId,version:2,patch:{title:'Competing Project'}},
    {type:'UPDATE_TASK',id:taskId,version:2,patch:{title:'Competing Task'}},
    {type:'SAVE_FTE_PLAN',expectedVersion:1,memberId:'alice',weekStart:'2026-09-14',workType:'PROJECT',taskId,plannedHours:9}
   ];
   for(const candidate of competing){let entered=false;const other=makeStore();await assert.rejects(other.withWriter(async()=>{entered=true;const before=await other.load(),applied=applyCommand(before,'pm',envelope(candidate),NOW);await other.save(before,applied.state);}),/WRITER_BUSY/);assert.equal(entered,false);}
  }finally{release();await held;}
  const afterCompetition=await repository.read(),heldPlan=planningData(afterCompetition,'pm',true).plans.find(row=>row.title==='Reviewed synthetic project'&&row.id!==plan.id);
  assert.ok(heldPlan);assert.equal(heldPlan.tasks[0].title,'Latest synthetic task');assert.equal(heldPlan.allocations[0].hours,6);
  assert.equal((await db.admin.query('select 1 from pm_workspace.request_receipts where scope=$1 and request_id=$2',[scope,heldRequest.requestId])).rowCount,1);

  await store.withWriter(async()=>{
   const before=await store.load();
   await db.admin.query('update pm_workspace.pm_projects set title=$3,version=version+1 where scope=$1 and id=$2',[scope,projectId,'Non-cooperating synthetic update']);
   const after=await store.load();
   assert.notEqual(before.projects[0].title,after.projects[0].title,'A writer that ignores the advisory lock can still change the source');
  });
 }finally{
  if(server)await new Promise<void>(resolve=>{server!.closeAllConnections();server!.close(()=>resolve());});
  await db.close();
 }
});
