import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {readPmState,writePmState} from '../server/postgres-state.ts';
import {PostgresBauStore} from '../server/bau-postgres.ts';
import {BauService,type BauStore,type BauSnapshot} from '../server/bau-service.ts';
import type {BauEnvelope} from '../src/domain/bau-envelope.ts';

const scope='test-bau-bound',now='2026-10-20T03:00:00Z',team='MASTER_ORDER_ALLOCATION',secret='local-only-bau-signature-secret-long';
const window={start:'2026-10-12',endExclusive:'2026-11-01'};
const template=(id:string)=>({id,teamId:team,ownerId:'alice',task:{title:'Synthetic BAU '+id,description:'Fixture',workstream:'MASTER_DATA',
 projectId:'',ownerId:'alice',priority:'NORMAL' as const,estimatedHours:2,requiresReview:false},
 rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},dueRule:{kind:'CALENDAR_DAYS',offset:4}});
const stateCommand=(id:string,requestId:string,version:number):BauEnvelope=>({requestId,command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:id,version,status:'PAUSED'}});

test('BAU PostgreSQL binds terminal results atomically with Task and occurrence state',{timeout:180000},async()=>{
 const f=await postgresFixture();
 try{
  await f.admin.query('grant pm_workspace_writer to '+new URL(f.runtimeUrl).username);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic bound bau fixture')",[scope]);
  const start=materializeCurrent(fixture());
  start.access={workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
   teamMemberships:[{id:'tm-alice',memberId:'alice',teamId:team,role:'TEAM_MEMBER',active:true,version:1,source:'MANUAL',createdAt:NOW,updatedAt:NOW}],
   projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
  const empty={...structuredClone(start),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
  await f.admin.query('begin');await writePmState(f.admin,scope,empty,start);await f.admin.query('commit');
  const store=new PostgresBauStore(f.pool,scope),service=new BauService(store,secret);
  for(const id of ['race-a','race-b','partial','confirmed']){
   await service.saveSchedule('pm','create-'+id,template(id),now);
   await service.setStatus('pm','activate-'+id,id,1,'ACTIVE',now);
  }
  async function race(id:string,rejectionFirst:boolean){
   const requestId='bound-race-'+id,first=stateCommand(id,requestId,rejectionFirst?3:2),second=stateCommand(id,requestId,rejectionFirst?2:3);
   let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{entered=resolve;});
   const gated:BauStore={scope,read:work=>store.read(work),transact:<T>(work:(draft:BauSnapshot)=>Promise<T>)=>
    store.transact(async draft=>{entered();await gate;return work(draft);})};
   const observed=<T>(promise:Promise<T>)=>promise.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
   const a=observed(new BauService(gated,secret).executeBound('pm',first,now));await ready;
   const b=observed(service.executeBound('pm',second,now));
   try{
    const deadline=Date.now()+3000;let waiting=false;
    while(Date.now()<deadline&&!waiting){
     const row=await f.admin.query("select exists(select 1 from pg_stat_activity where application_name='pm-kpi-integration' and wait_event_type='Lock' and wait_event='advisory') as waiting");
     waiting=row.rows[0].waiting===true;if(!waiting)await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal(waiting,true);
   }finally{release();}
   const [one,two]=await Promise.all([a,b]);assert.equal(two.ok,false);if(!two.ok)assert.equal(two.error.code,'IDEMPOTENCY_CONFLICT');
   assert.equal(one.ok,!rejectionFirst);if(!one.ok)assert.equal(one.error.code,'CONFLICT');
   assert.equal((await service.boundOutcome('pm',first,now)).status,rejectionFirst?'rejected':'completed');
  }
  await race('race-a',true);await race('race-b',false);

  const preview=await service.preview('pm','partial',window,now);
  const partial:BauEnvelope={requestId:'bound-partial-001',command:{type:'CONFIRM_BAU_OCCURRENCES',scheduleId:'partial',expectedVersion:2,
   previewToken:preview.token,selected:['2026-10-19','2026-10-12']}};
  const before=await readPmState(f.admin,scope);
  await assert.rejects(service.executeBound('pm',partial,now),(error:unknown)=>error instanceof Error&&(error as Error&{code?:string}).code==='VALIDATION'&&/catch-up/i.test(error.message));
  const after=await readPmState(f.admin,scope);assert.deepEqual(after.tasks,before.tasks);assert.deepEqual(after.activity,before.activity);
  assert.equal((await f.admin.query('select count(*)::int as n from pm_workspace.bau_occurrences where scope=$1 and schedule_id=$2',[scope,'partial'])).rows[0].n,0);
  assert.equal((await service.boundOutcome('pm',partial,now)).status,'rejected');

  const token=await service.preview('alice','confirmed',window,now);
  const confirm:BauEnvelope={requestId:'bound-confirm-001',command:{type:'CONFIRM_BAU_OCCURRENCES',scheduleId:'confirmed',expectedVersion:2,
   previewToken:token.token,selected:['2026-10-19']}};
  const first=await service.executeBound('alice',confirm,now);
  assert.deepEqual(await service.executeBound('alice',confirm,'2026-10-20T03:20:00Z'),first);
  assert.equal((await service.boundOutcome('alice',confirm,'2026-10-20T03:20:00Z')).status,'completed');
  assert.equal((await f.admin.query('select count(*)::int as n from pm_workspace.bau_occurrences where scope=$1 and schedule_id=$2',[scope,'confirmed'])).rows[0].n,1);

  await f.admin.query("update pm_workspace.kpi_documents set body=jsonb_set(body,'{readOnly}','true') where kind='system' and id='writes'");
  assert.equal((await service.boundOutcome('alice',confirm,now)).status,'completed');
  const blocked=stateCommand('race-a','readonly-conflict-001',99);
  await assert.rejects(service.executeBound('pm',blocked,now),{code:'READ_ONLY'});
  assert.equal((await service.boundOutcome('pm',blocked,now)).status,'unfinished');
  await f.admin.query('update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id=$2',[scope,'alice']);
  await assert.rejects(service.boundOutcome('alice',confirm,now),{code:'FORBIDDEN'});
 }finally{await f.close();}
});
