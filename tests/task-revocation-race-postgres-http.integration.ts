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

const team='MASTER_ORDER_ALLOCATION',taskId='synthetic-race-task';
const originalTitle='Synthetic race original',updatedTitle='Synthetic race committed';
type Reply={status:number;body:{error?:{code:string};result?:unknown}};

async function within<T>(promise:Promise<T>,milliseconds=30000):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Synthetic barrier timed out')),milliseconds);})]);}
 finally{if(timer)clearTimeout(timer);}
}

for(const ordering of ['task-first','revocation-first'] as const){
 test(`Task and Team revocation use the workspace writer lock: ${ordering}`,{timeout:180000},async()=>{
  const db=await postgresFixture(),scope='synthetic-task-race-'+ordering;
  const servers:Array<ReturnType<typeof createServer>>=[];
  let release=()=>{},pending:Promise<Reply>|undefined;
  try{
   await db.admin.query(`grant pm_workspace_writer to ${new URL(db.runtimeUrl).username}`);
   await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic-task-race')",[scope]);
   const state=materializeCurrent(fixture());
   state.members.forEach(row=>{row.name=row.id+' [SIMULATED]';row.email=row.id+'@example.invalid';row.googleSub='synthetic-sub-'+row.id;});
   state.tasks=[task(taskId,'alice',{title:originalTitle,workstream:'MASTER_DATA'})];
   state.access={workspaceRoles:[{id:'admin-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
    teamMemberships:[{id:'alice-a',memberId:'alice',teamId:team,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}],
    projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
   const empty:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
   await db.admin.query('begin');
   try{await writePmState(db.admin,scope,empty,state);await db.admin.query('commit');}
   catch(error){await db.admin.query('rollback');throw error;}

   let entered!:()=>void;
   const enteredBarrier=new Promise<void>(resolve=>{entered=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;});
   const repository=(pause:boolean)=>{
    const store=Object.assign(Object.create(PostgresStateStore.prototype),{scope,pool:db.pool,active:null}) as PostgresStateStore;
    if(pause){
     const originalLoad=store.load.bind(store);let armed=true;
     store.load=async()=>{const snapshot=await originalLoad();if(armed){armed=false;entered();await hold;}return snapshot;};
    }
    return new Repository(store);
   };
   const secret='synthetic-task-race-http-secret-more-than-32-bytes';
   const origins:string[]=[];
   for(const pause of [true,false]){
    const cfg={mode:'google' as const,origin:'http://127.0.0.1',secret,googleClientId:'synthetic',workspaceId:scope};
    const handler=createApiHandler(cfg,repository(pause),undefined,undefined,undefined,{log:()=>{}});
    const server=createServer((req,res)=>{void handler(req,res);});servers.push(server);
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;origins.push(cfg.origin);
   }
   const sessions=Object.fromEntries(state.members.map(row=>[row.id,issueSession(row,secret)]));
   const request=async(instance:number,actor:string,envelope:unknown)=>{
    const signed=sessions[actor];assert.ok(signed);
    const response=await fetch(origins[instance]+'/api/commands',{method:'POST',headers:{Origin:origins[instance],
     Cookie:'pm_session='+signed.token,'Content-Type':'application/json','X-CSRF-Token':signed.claims.csrf},body:JSON.stringify(envelope)});
    return {status:response.status,body:await response.json() as Reply['body']};
   };
   const updateCommand:Command={type:'UPDATE_TASK',id:taskId,version:1,patch:{title:updatedTitle}};
   const update={requestId:'synthetic-race-task-request',command:updateCommand};
   const revoke={requestId:'synthetic-race-revoke-request',command:{type:'SET_MEMBER_TEAM_ROLE',memberId:'alice',teamId:team,role:'TEAM_MEMBER',active:false,expectedVersion:1}};
   const snapshot=async()=>{
    const result:Record<string,unknown[]>={};
    for(const [name,order] of [['pm_tasks','id'],['request_receipts','actor_id,request_id'],['activity_events','id'],['pm_event_requests','event_id'],['pm_team_memberships','id']] as const){
     const rows=await db.admin.query(`select to_jsonb(r) as row from pm_workspace.${name} r where scope=$1 order by ${order}`,[scope]);
     result[name]=rows.rows.map(row=>row.row);
    }
    return result;
   };
   const baseline=await snapshot();
   const first=ordering==='task-first'?{actor:'alice',envelope:update}:{actor:'pm',envelope:revoke};
   const second=ordering==='task-first'?{actor:'pm',envelope:revoke}:{actor:'alice',envelope:update};
   pending=request(0,first.actor,first.envelope);
   await within(Promise.race([enteredBarrier,pending.then(()=>{throw Error('First request finished before barrier');})]));
   // This independent connection proves that the workspace advisory lock is held.
   await db.admin.query('begin');
   try{
    const lock=await db.admin.query('select pg_try_advisory_xact_lock(hashtextextended($1,0)) as acquired',['pm_workspace:'+scope]);
    assert.equal(lock.rows[0].acquired,false);
   }finally{await db.admin.query('rollback');}
   const busy=await within(request(1,second.actor,second.envelope));
   assert.equal(busy.status,503);assert.equal(busy.body.error?.code,'WRITER_BUSY');
   assert.deepEqual(await snapshot(),baseline,'The busy request and held transaction have no committed effects');
   release();const firstCommitted=await within(pending);pending=undefined;
   assert.equal(firstCommitted.status,200);
   assert.deepEqual(firstCommitted.body,ordering==='task-first'?{result:{id:taskId,version:2}}:{result:{id:'alice-a',version:2}});
   const afterFirst=await snapshot();assert.notDeepEqual(afterFirst,baseline);
   const retried=await within(request(1,second.actor,second.envelope));
   if(ordering==='task-first'){
    assert.equal(retried.status,200);assert.deepEqual(retried.body,{result:{id:'alice-a',version:2}});
    const afterBoth=await snapshot();
    const replay=await within(request(0,'alice',update));assert.equal(replay.status,200);assert.deepEqual(replay.body,firstCommitted.body);
    const changed=await within(request(0,'alice',{...update,command:{...updateCommand,patch:{title:'Synthetic changed payload'}}}));
    assert.equal(changed.status,409);assert.equal(changed.body.error?.code,'IDEMPOTENCY_CONFLICT');
    assert.deepEqual(await snapshot(),afterBoth,'Replay and conflict add no effects');
   }else{
    assert.equal(retried.status,403);assert.equal(retried.body.error?.code,'FORBIDDEN');
    const changed=await within(request(1,'alice',{...update,command:{...updateCommand,patch:{title:'Synthetic changed payload'}}}));
    assert.equal(changed.status,403);assert.equal(changed.body.error?.code,'FORBIDDEN');
    const fresh=await within(request(1,'alice',{...update,requestId:'synthetic-race-fresh-request'}));
    assert.equal(fresh.status,403);assert.equal(fresh.body.error?.code,'FORBIDDEN');
    assert.deepEqual(await snapshot(),afterFirst,'Denied retries add no effects');
   }
   const taskRows=await db.admin.query('select title,version from pm_workspace.pm_tasks where scope=$1 and id=$2',[scope,taskId]);
   assert.deepEqual(taskRows.rows,[{title:ordering==='task-first'?updatedTitle:originalTitle,version:ordering==='task-first'?2:1}]);
   const membership=await db.admin.query('select m.active as member_active,t.active as membership_active,t.version from pm_workspace.pm_members m join pm_workspace.pm_team_memberships t on t.scope=m.scope and t.member_id=m.id where m.scope=$1 and m.id=$2 and t.team_id=$3',[scope,'alice',team]);
   assert.deepEqual(membership.rows,[{member_active:true,membership_active:false,version:2}]);
   const receipts=await db.admin.query('select actor_id,request_id,request_hash,result from pm_workspace.request_receipts where scope=$1 order by actor_id,request_id',[scope]);
   const audit=await db.admin.query('select a.actor_id,a.action,r.request_id,r.request_hash,r.result from pm_workspace.pm_event_requests r join pm_workspace.activity_events a on a.scope=r.scope and a.id=r.event_id where r.scope=$1 order by a.actor_id,r.request_id',[scope]);
   const expectedActors=ordering==='task-first'?['alice','pm']:['pm'];
   assert.deepEqual(receipts.rows.map(row=>row.actor_id),expectedActors);assert.deepEqual(audit.rows.map(row=>row.actor_id),expectedActors);
   for(const row of receipts.rows){
    const event=audit.rows.find(candidate=>candidate.actor_id===row.actor_id&&candidate.request_id===row.request_id);
    assert.ok(event);assert.equal(event.request_hash,row.request_hash);assert.deepEqual(event.result,row.result);
    assert.equal(event.action,row.actor_id==='alice'?'UPDATE_TASK':'SET_MEMBER_TEAM_ROLE');
    if(row.actor_id==='alice')assert.equal(row.request_hash,commandHash(updateCommand));
   }
  }finally{
   release();if(pending)await pending.catch(()=>{});
   for(const server of servers)await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});
   await db.close();
  }
 });
}
