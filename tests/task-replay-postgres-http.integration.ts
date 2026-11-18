import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,task,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {emptyFteState,type State,type Command} from '../src/domain/model.ts';
import {commandHash} from '../src/domain/engine.ts';
import {PostgresStateStore,writePmState} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';

const scope='synthetic-task-replay',teamA='MASTER_ORDER_ALLOCATION',teamB='DATA_REPORT';
const requestId='synthetic-task-update-001',taskId='synthetic-task-a';
const beforeTitle='Synthetic original title',committedTitle='Synthetic committed title';

test('Task HTTP/PostgreSQL preserves the original replay after Team access is revoked',{timeout:180000},async()=>{
 const db=await postgresFixture();let server:ReturnType<typeof createServer>|undefined;
 try{
  // The fixture role belongs only to a newly created local database.
  await db.admin.query(`grant pm_workspace_writer to ${new URL(db.runtimeUrl).username}`);
  await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic-task-replay')",[scope]);
  const state=materializeCurrent(fixture());
  state.members.forEach(row=>{row.name=row.id+' [SIMULATED]';row.email=row.id+'@example.invalid';row.googleSub='synthetic-sub-'+row.id;});
  state.tasks=[task(taskId,'alice',{title:beforeTitle,workstream:'MASTER_DATA'})];
  state.access={workspaceRoles:[{id:'admin-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
   teamMemberships:[
    {id:'alice-a',memberId:'alice',teamId:teamA,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
    {id:'bob-b',memberId:'bob',teamId:teamB,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}
   ],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
  const empty:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
  await db.admin.query('begin');
  try{await writePmState(db.admin,scope,empty,state);await db.admin.query('commit');}
  catch(error){await db.admin.query('rollback');throw error;}

  // Use the real PostgreSQL methods and role, without constructing a remote pool.
  const repository=()=>new Repository(Object.assign(Object.create(PostgresStateStore.prototype),{scope,pool:db.pool,active:null}) as PostgresStateStore);
  const cfg={mode:'google' as const,origin:'http://127.0.0.1',secret:'synthetic-task-replay-http-secret-more-than-32-bytes',googleClientId:'synthetic',workspaceId:scope};
  let handler=createApiHandler(cfg,repository(),undefined,undefined,undefined,{log:()=>{}});
  server=createServer((req,res)=>{void handler(req,res);});
  await new Promise<void>((resolve,reject)=>{server!.once('error',reject);server!.listen(0,'127.0.0.1',resolve);});
  cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const sessions=Object.fromEntries(state.members.map(row=>[row.id,issueSession(row,cfg.secret)]));
  const request=async(actor:string,path:string,envelope?:unknown)=>{
   const signed=sessions[actor];assert.ok(signed);
   const response=await fetch(cfg.origin+path,{method:envelope===undefined?'GET':'POST',headers:{Origin:cfg.origin,
    Cookie:'pm_session='+signed.token,...(envelope===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':signed.claims.csrf})},
    ...(envelope===undefined?{}:{body:JSON.stringify(envelope)})});
   return {status:response.status,body:await response.json()};
  };
  const command:Command={type:'UPDATE_TASK',id:taskId,version:1,patch:{title:committedTitle}};
  const original={requestId,command};
  const detail=await request('alice','/api/task-detail?taskId='+taskId);
  assert.equal(detail.status,200);assert.equal(detail.body.task.id,taskId);assert.equal(detail.body.task.title,beforeTitle);
  assert.equal((await request('bob','/api/task-detail?taskId='+taskId)).status,404);
  const committed=await request('alice','/api/commands',original);
  assert.equal(committed.status,200);assert.deepEqual(committed.body,{result:{id:taskId,version:2}});
  const receipt=await db.admin.query('select actor_id,request_id,request_hash,result from pm_workspace.request_receipts where scope=$1 and actor_id=$2 and request_id=$3',[scope,'alice',requestId]);
  assert.equal(receipt.rowCount,1);assert.deepEqual(receipt.rows[0],{actor_id:'alice',request_id:requestId,request_hash:commandHash(command),result:committed.body.result});
  const audit=await db.admin.query('select a.actor_id,a.action,a.entity_id,r.request_id,r.request_hash,r.result from pm_workspace.pm_event_requests r join pm_workspace.activity_events a on a.scope=r.scope and a.id=r.event_id where r.scope=$1 and r.request_id=$2',[scope,requestId]);
  assert.equal(audit.rowCount,1);assert.deepEqual(audit.rows[0],{actor_id:'alice',action:'UPDATE_TASK',entity_id:taskId,request_id:requestId,request_hash:commandHash(command),result:committed.body.result});

  const revoke=await request('pm','/api/commands',{requestId:'synthetic-revoke-team-001',command:{type:'SET_MEMBER_TEAM_ROLE',memberId:'alice',teamId:teamA,role:'TEAM_MEMBER',active:false,expectedVersion:1}});
  assert.equal(revoke.status,200);assert.deepEqual(revoke.body,{result:{id:'alice-a',version:2}});
  const current=await db.admin.query('select m.active as member_active,t.active as membership_active,t.version from pm_workspace.pm_members m join pm_workspace.pm_team_memberships t on t.scope=m.scope and t.member_id=m.id where m.scope=$1 and m.id=$2 and t.team_id=$3',[scope,'alice',teamA]);
  assert.deepEqual(current.rows,[{member_active:true,membership_active:false,version:2}]);
  const snapshot=async()=>{
   const result:Record<string,unknown[]>={};
   for(const [name,order] of [['pm_tasks','id'],['request_receipts','actor_id,request_id'],['activity_events','id'],['pm_event_requests','event_id'],['pm_team_memberships','id']] as const){
    const rows=await db.admin.query(`select to_jsonb(r) as row from pm_workspace.${name} r where scope=$1 order by ${order}`,[scope]);
    result[name]=rows.rows.map(row=>row.row);
   }
   return result;
  };
  const afterRevoke=await snapshot();
  // A fresh handler and repository cannot reuse the prior instance's memory.
  handler=createApiHandler(cfg,repository(),undefined,undefined,undefined,{log:()=>{}});
  const hidden=await request('alice','/api/task-detail?taskId='+taskId);assert.equal(hidden.status,404);assert.equal(hidden.body.error.code,'NOT_FOUND');
  assert.doesNotMatch(JSON.stringify(hidden.body),/Synthetic committed title/);
  const replay=await request('alice','/api/commands',original);assert.equal(replay.status,200);assert.deepEqual(replay.body,committed.body);
  const different=await request('alice','/api/commands',{requestId,command:{...command,patch:{title:'Synthetic different payload'}}});
  assert.equal(different.status,409);assert.equal(different.body.error.code,'IDEMPOTENCY_CONFLICT');
  const denied=await request('alice','/api/commands',{requestId:'synthetic-fresh-denied-001',command:{...command,version:2,patch:{title:'Synthetic denied update'}}});
  assert.equal(denied.status,403);assert.equal(denied.body.error.code,'FORBIDDEN');
  const other=await request('bob','/api/commands',original);assert.equal(other.status,403);assert.equal(other.body.error.code,'FORBIDDEN');
  assert.doesNotMatch(JSON.stringify(other.body),/Synthetic committed title/);
  assert.deepEqual(await snapshot(),afterRevoke);
  const target=await db.admin.query('select title,version from pm_workspace.pm_tasks where scope=$1 and id=$2',[scope,taskId]);
  assert.deepEqual(target.rows,[{title:committedTitle,version:2}]);
  const deniedReceipts=await db.admin.query('select actor_id,request_id from pm_workspace.request_receipts where scope=$1 and ((actor_id=$2 and request_id=$3) or (actor_id=$4 and request_id=$5))',[scope,'alice','synthetic-fresh-denied-001','bob',requestId]);
  assert.equal(deniedReceipts.rowCount,0);
 }finally{
  if(server)await new Promise<void>(resolve=>{server!.closeAllConnections();server!.close(()=>resolve());});
  await db.close();
 }
});
