import test from 'node:test';
import assert from 'node:assert/strict';
import {BauService,MemoryBauStore,type BauStore,type BauSnapshot} from '../server/bau-service.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {parseBauEnvelope,type BauEnvelope} from '../src/domain/bau-envelope.ts';
import type {BauScheduleDefinition} from '../src/domain/bau-model.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';
import {fixture,NOW} from './fixtures.ts';

const at='2026-10-20T03:00:00Z',team='MASTER_ORDER_ALLOCATION',secret='local-test-signing-secret-32-bytes-min';
const window={start:'2026-10-12',endExclusive:'2026-11-01'};
function setup(){
 const state=fixture();state.access=emptyAccessState();state.access.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'};
 state.access.workspaceRoles.push({id:'admin',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 state.access.teamMemberships.push(
  {id:'alice-team',memberId:'alice',teamId:team,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
  {id:'pm-team',memberId:'pm',teamId:team,role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'});
 const store=new MemoryBauStore(state,'test-workspace');return {store,service:new BauService(store,secret)};
}
const schedule=():BauScheduleDefinition=>({id:'weekly-maintenance',teamId:team,ownerId:'alice',
 task:{title:'Synthetic maintenance',description:'Synthetic',workstream:'MASTER_DATA',projectId:'',ownerId:'alice',priority:'NORMAL',estimatedHours:2,requiresReview:false},
 rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},dueRule:{kind:'CALENDAR_DAYS',offset:4}});
async function active(service:BauService){
 await service.saveSchedule('pm','legacy-create-001',schedule(),at);
 await service.setStatus('pm','legacy-active-001','weekly-maintenance',1,'ACTIVE',at);
}
const state=(requestId:string,version:number,status:'ACTIVE'|'PAUSED'='PAUSED'):BauEnvelope=>({requestId,
 command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:'weekly-maintenance',version,status}});
async function confirm(service:BauService,actor='alice',requestId='bound-confirm-001',selected=['2026-10-19']):Promise<BauEnvelope>{
 const preview=await service.preview(actor,'weekly-maintenance',window,at);
 return {requestId,command:{type:'CONFIRM_BAU_OCCURRENCES',scheduleId:'weekly-maintenance',expectedVersion:2,previewToken:preview.token,selected}};
}

test('BAU bound conflict remains terminal if the requested version later becomes current',async()=>{
 const {store,service}=setup();await active(service);const original=state('bound-stale-001',3);
 await assert.rejects(service.executeBound('pm',original,at),{code:'CONFLICT'});
 assert.deepEqual(await service.boundOutcome('pm',original,at),{status:'rejected',requestId:original.requestId,bindingVersion:1,
  commandHash:await envelopeDigest('bau',parseBauEnvelope(original)),error:{code:'CONFLICT',status:409}});
 await service.executeBound('pm',state('later-valid-001',2),at);
 await assert.rejects(service.executeBound('pm',original,at),{code:'CONFLICT'});
 await assert.rejects(service.executeBound('pm',state(original.requestId,3,'ACTIVE'),at),{code:'IDEMPOTENCY_CONFLICT'});
 assert.equal((await store.read(draft=>draft.ledger.schedules['weekly-maintenance'])).version,3);
});

test('BAU matching confirmed receipt survives token expiry while a different token cannot match',async()=>{
 const {store,service}=setup();await active(service);const original=await confirm(service);
 const first=await service.executeBound('alice',original,at),later='2026-10-20T03:20:00Z';
 assert.deepEqual(await service.executeBound('alice',original,later),first);
 assert.equal((await service.boundOutcome('alice',original,later)).status,'completed');
 const replacement=await confirm(service,'alice',original.requestId);
 if(replacement.command.type!=='CONFIRM_BAU_OCCURRENCES')throw Error('fixture');
 replacement.command.previewToken=(await service.preview('alice','weekly-maintenance',window,later)).token;
 await assert.rejects(service.executeBound('alice',replacement,later),{code:'IDEMPOTENCY_CONFLICT'});
 if(original.command.type!=='CONFIRM_BAU_OCCURRENCES')throw Error('fixture');
 const {type,...confirmation}=original.command;void type;
 await assert.rejects(service.confirm('alice',{...confirmation,requestId:original.requestId},later),{code:'BOUND_RECEIPT_REQUIRED'});
 assert.equal(store.occurrences().length,1);
});

test('BAU expired new token and legacy token-excluding receipt stay unresolved',async()=>{
 const {service}=setup();await active(service);
 const expired=await confirm(service,'alice','expired-new-001');
 await assert.rejects(service.executeBound('alice',expired,'2026-10-20T03:20:00Z'),{code:'TOKEN_EXPIRED'});
 assert.equal((await service.boundOutcome('alice',expired,'2026-10-20T03:20:00Z')).status,'unfinished');
 const legacy=await confirm(service,'alice','legacy-confirm-001');
 if(legacy.command.type!=='CONFIRM_BAU_OCCURRENCES')throw Error('fixture');
 const {type,...confirmation}=legacy.command;void type;
 await service.confirm('alice',{...confirmation,requestId:legacy.requestId},at);
 assert.equal((await service.boundOutcome('alice',legacy,at)).status,'legacy_unbound');
 await assert.rejects(service.executeBound('alice',legacy,at));
});

test('BAU rolls back earlier generated Task and occurrence before recording a terminal rejection',async()=>{
 const {store,service}=setup();await active(service);
 const original=await confirm(service,'pm','partial-reject-001',['2026-10-19','2026-10-12']);
 const before=store.snapshot();await assert.rejects(service.executeBound('pm',original,at),(error:unknown)=>
  error instanceof Error&&(error as Error&{code?:string}).code==='VALIDATION'&&/catch-up/i.test(error.message));
 assert.deepEqual(store.snapshot(),before);assert.equal(store.occurrences().length,0);
 assert.equal((await service.boundOutcome('pm',original,at)).status,'rejected');
 await assert.rejects(service.executeBound('pm',original,at),{code:'VALIDATION'});
 if(original.command.type!=='CONFIRM_BAU_OCCURRENCES')throw Error('fixture');
 const {type,...confirmation}=original.command;void type;
 await assert.rejects(service.confirm('pm',{...confirmation,requestId:original.requestId},at),{code:'BOUND_RECEIPT_REQUIRED'});
 assert.equal(store.occurrences().length,0);
});

test('BAU does not certify an early failure when later occurrence authorization is denied',async()=>{
 const {store,service}=setup();await active(service);
 const original=await confirm(service,'alice','member-overdue-001',['2026-10-19','2026-10-12']);
 await assert.rejects(service.executeBound('alice',original,at));assert.equal(store.occurrences().length,0);
 assert.equal(await store.read(draft=>Object.hasOwn(draft.ledger.receipts,JSON.stringify(['alice',original.requestId]))),false);
 await assert.rejects(service.boundOutcome('alice',original,at),{code:'FORBIDDEN'});
});

test('BAU Future outcome remains unresolved when an affected override owner leaves scope',async()=>{
 const {store,service}=setup();
 store.mutateState(state=>{
  state.access!.teamMemberships.push({id:'bob-team',memberId:'bob',teamId:team,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'});
 });
 await active(service);
 await service.overrideThis('pm','legacy-override-001','weekly-maintenance',2,'2026-10-19',{ownerId:'bob'},'Synthetic override',at);
 store.mutateState(state=>{
  state.access!.workspaceRoles=state.access!.workspaceRoles.filter(row=>row.memberId!=='pm');
  state.access!.teamMemberships=state.access!.teamMemberships.filter(row=>row.memberId!=='bob');
 });
 const input:BauEnvelope={requestId:'future-hidden-override-001',command:{type:'CHANGE_BAU_FUTURE',scheduleId:'weekly-maintenance',version:4,
  effectiveFrom:'2026-10-19',changes:{dueRule:{kind:'CALENDAR_DAYS',offset:5}},reason:'Synthetic future change'}};
 await assert.rejects(service.executeBound('pm',input,at),{code:'FORBIDDEN'});
 assert.equal(await store.read(draft=>Object.hasOwn(draft.ledger.receipts,JSON.stringify(['pm',input.requestId]))),false);
 await assert.rejects(service.boundOutcome('pm',input,at),{code:'FORBIDDEN'});
});

test('BAU create conflict remains unresolved when the existing schedule owner leaves scope',async()=>{
 const {store,service}=setup();
 store.mutateState(state=>state.access!.teamMemberships.push({id:'bob-team',memberId:'bob',teamId:team,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}));
 const existing=schedule();existing.ownerId='bob';existing.task.ownerId='bob';
 await service.saveSchedule('pm','legacy-bob-create-001',existing,at);
 store.mutateState(state=>{
  state.access!.workspaceRoles=state.access!.workspaceRoles.filter(row=>row.memberId!=='pm');
  state.access!.teamMemberships=state.access!.teamMemberships.filter(row=>row.memberId!=='bob');
 });
 const input:BauEnvelope={requestId:'create-hidden-existing-001',command:{type:'SAVE_BAU_SCHEDULE',definition:schedule()}};
 await assert.rejects(service.executeBound('pm',input,at),{code:'FORBIDDEN'});
 assert.equal(await store.read(draft=>Object.hasOwn(draft.ledger.receipts,JSON.stringify(['pm',input.requestId]))),false);
 await assert.rejects(service.boundOutcome('pm',input,at),{code:'FORBIDDEN'});
});

test('BAU persistence failure never publishes a bound receipt or a partial schedule change',async()=>{
 const {store,service}=setup();await active(service);
 const failing:BauStore={scope:store.scope,read:work=>store.read(work),transact:<T>(work:(draft:BauSnapshot)=>Promise<T>)=>
  store.transact(async draft=>{await work(draft);throw Error('SYNTHETIC_PERSIST_FAILURE');})};
 const input=state('persist-failure-001',2);
 await assert.rejects(new BauService(failing,secret).executeBound('pm',input,at),/SYNTHETIC_PERSIST_FAILURE/);
 assert.equal((await service.boundOutcome('pm',input,at)).status,'unfinished');
 assert.equal((await store.read(draft=>draft.ledger.schedules['weekly-maintenance'])).version,2);
});

test('BAU memory transaction does not overwrite an authority change made in flight',async()=>{
 const {store}=setup();let release!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{entered=resolve;});
 const transaction=store.transact(async draft=>{entered();await gate;draft.ledger.receipts['synthetic']={hash:'a'.repeat(64),action:'STATE',scheduleId:'fake',result:{id:'fake',version:1}};});
 await ready;store.mutateState(state=>{state.access!.teamMemberships=state.access!.teamMemberships.filter(row=>row.memberId!=='alice');});
 release();await assert.rejects(transaction,/authorit|context|changed/i);
 assert.equal(store.snapshot().access!.teamMemberships.some(row=>row.memberId==='alice'),false);
 assert.equal(await store.read(draft=>Object.hasOwn(draft.ledger.receipts,'synthetic')),false);
});

test('BAU same-ID different commands serialize in both arrival orders',async()=>{
 for(const rejectionFirst of [true,false]){
  const {store,service}=setup();await active(service);
  const requestId='race-request-001',rejected=state(requestId,3),valid=state(requestId,2);
  const [first,second]=await Promise.allSettled(rejectionFirst
   ?[service.executeBound('pm',rejected,at),service.executeBound('pm',valid,at)]
   :[service.executeBound('pm',valid,at),service.executeBound('pm',rejected,at)]);
  assert.equal(first.status,rejectionFirst?'rejected':'fulfilled');assert.equal(second.status,'rejected');
  if(second.status==='rejected')assert.equal(second.reason.code,'IDEMPOTENCY_CONFLICT');
  const outcome=await service.boundOutcome('pm',rejectionFirst?rejected:valid,at);
  assert.equal(outcome.status,rejectionFirst?'rejected':'completed');
  assert.equal((await store.read(draft=>draft.ledger.schedules['weekly-maintenance'])).version,rejectionFirst?2:3);
 }
});

test('BAU identical concurrent retries share one committed result',async()=>{
 const {store,service}=setup();await active(service);
 const input=state('identical-race-001',2);
 const [first,second]=await Promise.all([service.executeBound('pm',input,at),service.executeBound('pm',input,at)]);
 assert.deepEqual(first,second);assert.deepEqual(first,{id:'weekly-maintenance',version:3});
 assert.equal((await store.read(draft=>draft.ledger.schedules['weekly-maintenance'])).version,3);
 assert.equal((await service.boundOutcome('pm',input,at)).status,'completed');
});

test('BAU corrupt existing receipts are never treated as absent by bound or legacy calls',async()=>{
 const {store,service}=setup();await active(service);const input=state('corrupt-receipt-001',2);
 const identity=JSON.stringify(['pm',input.requestId]);
 await store.transact(async draft=>{draft.ledger.receipts[identity]=null as never;});
 await assert.rejects(service.executeBound('pm',input,at),{code:'RECEIPT_CORRUPT'});
 await assert.rejects(service.setStatus('pm',input.requestId,'weekly-maintenance',2,'PAUSED',at),{code:'RECEIPT_CORRUPT'});
 assert.equal((await store.read(draft=>draft.ledger.schedules['weekly-maintenance'])).version,2);
 assert.equal(await store.read(draft=>draft.ledger.receipts[identity]),null);
});
