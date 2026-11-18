import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyAccessState} from '../src/domain/access.ts';
import {member} from './fixtures.ts';
import {MemoryKpiPeriodStore,type KpiPeriodStore,type KpiPeriodTransaction} from '../server/kpi-period-store.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import {DomainError} from '../src/domain/validation.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';
import {parseKpiPeriodEnvelope} from '../src/domain/kpi-period-envelope.ts';

const at='2026-10-09T03:00:00Z';
const membership=(id:string,teamId:string,role:'TEAM_MEMBER'|'TEAM_PM')=>({
  id:'membership-'+id,memberId:id,teamId,role,active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL' as const,
});
function testStore(){
  const access=emptyAccessState();
  access.cutover={mode:'ENFORCED',version:1,updatedAt:at,updatedBy:'admin'};
  access.workspaceRoles.push({id:'admin-role',memberId:'admin',role:'WORKSPACE_ADMIN',version:1,createdAt:at,updatedAt:at});
  access.teamMemberships.push(membership('alice','TEAM_A','TEAM_MEMBER'),membership('pm','TEAM_A','TEAM_PM'),
    membership('reviewer','TEAM_A','TEAM_PM'),membership('bob','TEAM_B','TEAM_PM'));
  return new MemoryKpiPeriodStore({
    scope:'test-workspace',
    members:[member('admin'),member('pm'),member('reviewer'),member('alice'),member('bob')],
    access,
    activeTeamIds:['TEAM_A','TEAM_B'],
    kpis:[
      {id:101,teamId:'TEAM_A',title:'Quality',unit:'%',definitionVersion:1,target:'99.5'},
      {id:202,teamId:'TEAM_B',title:'Private',unit:'%',definitionVersion:1,target:'95'},
    ],
  });
}
const manifest=()=>[{kpiId:101,definitionVersion:1,title:'Quality',unit:'%',aggregation:'RATIO_OF_SUMS',
  direction:'HIGHER_IS_BETTER',target:'99.5',weightBps:10000,editorIds:['alice'],
  slots:[{inputKey:'monthly',required:true,sourceContract:'certified-monthly',
    coverage:{start:'2026-10-01',endExclusive:'2026-11-01'}}]}];
const create=(requestId='create-req-001')=>({requestId,command:{type:'CREATE_KPI_CYCLE',id:'cycle-2026-10',
  teamId:'TEAM_A',periodSchemeId:'monthly-team',month:'2026-10',manifest:manifest()}});
const evidence=()=>({kpiId:101,observation:{inputKey:'monthly',sourceKey:'summary-oct',numerator:'99',denominator:'100',
  coverage:{start:'2026-10-01',endExclusive:'2026-11-01'}},
  evidence:{reference:'fixture:quality-2026-10',contentHash:'a'.repeat(64)},attested:true,reason:''});
const save=(version:number, requestId='save-req-001')=>({requestId,cycleId:'cycle-2026-10',
  command:{type:'SAVE_KPI_MEASUREMENT',version,...evidence()}});

test('KP1 Task3: distinct scoped receipt replays exactly once and mismatched payload conflicts',async()=>{
  const store=testStore(),service=new KpiPeriodService(store);
  const input=create();
  const first=await service.execute('pm',input,at);
  assert.equal(first.version,1);
  assert.deepEqual(await service.execute('pm',input,at),first);
  assert.equal((await service.detail('pm','cycle-2026-10')).events.length,1);
  assert.equal(store.auditEvents().length,1);
  await assert.rejects(service.execute('pm',{...create(),command:{...input.command,month:'2026-09'}},at),/IDEMPOTENCY_CONFLICT/);
  assert.deepEqual(await service.outcome('pm',input.requestId),{status:'completed',result:first});
});

test('KP1 Task3: current Team boundaries deny hidden read, command and receipt replay',async()=>{
  const store=testStore(),service=new KpiPeriodService(store);
  await service.execute('pm',create(),at);
  assert.equal((await service.query('bob',{teamId:'TEAM_A'})).items.length,0);
  await assert.rejects(service.detail('bob','cycle-2026-10'),/FORBIDDEN|NOT_FOUND/);
  await assert.rejects(service.execute('bob',save(1,'hidden-team-save'),at),/FORBIDDEN/);
  assert.equal((await service.query('alice',{teamId:'TEAM_A'})).items.length,1);
  assert.deepEqual(await service.outcome('bob','create-req-001'),{status:'unfinished'});
  store.updateAccess(access=>{access.teamMemberships=access.teamMemberships.filter(x=>x.memberId!=='pm')});
  await assert.rejects(service.execute('pm',create(),at),/FORBIDDEN/);
  await assert.rejects(service.outcome('pm','create-req-001'),/FORBIDDEN/);
});

test('KP1 Task3: stale version, failed transaction and same-ID concurrent writers do not append phantom revisions',async()=>{
  const store=testStore(),service=new KpiPeriodService(store);
  await service.execute('pm',create(),at);
  store.failNextAudit();
  await assert.rejects(service.execute('alice',save(1,'fail-save-001'),at),/TEST_AUDIT_FAILURE/);
  assert.equal((await service.detail('alice','cycle-2026-10')).measurements.length,0);
  assert.deepEqual(await service.outcome('alice','fail-save-001'),{status:'unfinished'});
  const writes=await Promise.allSettled([service.execute('alice',save(1,'concurrent-a'),at),
    service.execute('alice',save(1,'concurrent-b'),at)]);
  assert.deepEqual(writes.map(x=>x.status).sort(),['fulfilled','rejected']);
  assert.equal((await service.detail('alice','cycle-2026-10')).measurements.length,1);
  assert.equal(store.auditEvents().length,2);
});

test('KP1 Task3: source identities and target/definition version must be real and stable at creation',async()=>{
  const store=testStore(),service=new KpiPeriodService(store);
  await assert.rejects(service.execute('pm',{...create(),command:{...create().command,
    manifest:[{...manifest()[0],kpiId:202}]}},at),/FORBIDDEN|VALIDATION/);
  await assert.rejects(service.execute('pm',{...create(),command:{...create().command,
    manifest:[{...manifest()[0],definitionVersion:999}]}},at),/CONFLICT|VALIDATION/);
  await assert.rejects(service.execute('pm',{...create(),command:{...create().command,
    manifest:[{...manifest()[0],target:'89'}]}},at),/CONFLICT|VALIDATION/);
  assert.equal((await service.query('pm',{teamId:'TEAM_A'})).items.length,0);
});

test('KP1 Task3: demotion inside a formerly visible Team revokes management receipt and create replay',async()=>{
  const store=testStore(),service=new KpiPeriodService(store);
  await service.execute('pm',create(),at);
  store.updateAccess(access=>{
    const membership=access.teamMemberships.find(row=>row.memberId==='pm');
    if(!membership)throw Error('missing seeded membership');
    membership.role='TEAM_MEMBER';
  });
  await assert.rejects(service.execute('pm',create(),at),/FORBIDDEN/);
  await assert.rejects(service.outcome('pm','create-req-001'),/FORBIDDEN/);
});

test('KP1 Task3: author/reviewer close preserves immutable published data in committed storage',async()=>{
  const store=testStore(),service=new KpiPeriodService(store);
  await service.execute('pm',create(),at);
  await service.execute('alice',save(1),at);
  await service.execute('alice',{requestId:'submit-001',cycleId:'cycle-2026-10',
    command:{type:'SUBMIT_KPI_CYCLE',version:2}},at);
  await service.execute('reviewer',{requestId:'review-001',cycleId:'cycle-2026-10',
    command:{type:'REVIEW_KPI_MEASUREMENT',version:3,kpiId:101,inputKey:'monthly',measurementRevision:1}},at);
  await service.execute('pm',{requestId:'close-001',cycleId:'cycle-2026-10',
    command:{type:'CLOSE_KPI_CYCLE',version:4}},'2026-10-31T17:00:00Z');
  const old=await service.detail('alice','cycle-2026-10');
  assert.equal(old.publications.length,1);
  assert.equal(old.publications[0].summary.scorecard.finalScore!==null,true);
  assert.equal(store.publicationHistory().length,1);
  assert.equal(store.measurementHistory().length,1);
  assert.equal((await service.detail('alice','cycle-2026-10')).status,'CLOSED');
});

test('KP1 bound terminal conflict stays rejected even if a later version would allow it',async()=>{
 const store=testStore(),service=new KpiPeriodService(store);await service.execute('pm',create(),at);
 const original=save(2,'terminal-stale-001');
 await assert.rejects(service.execute('alice',original,at),{code:'CONFLICT'});
 const outcome=await service.boundOutcome('alice',original);
 assert.deepEqual(outcome,{status:'rejected',requestId:original.requestId,bindingVersion:1,
  commandHash:await envelopeDigest('period',parseKpiPeriodEnvelope(original)),error:{code:'CONFLICT',status:409}});
 assert.equal((await service.detail('alice','cycle-2026-10')).measurements.length,0);
 await service.execute('alice',save(1,'later-valid-001'),at);
 await assert.rejects(service.execute('alice',original,at),{code:'CONFLICT'});
 assert.equal((await service.detail('alice','cycle-2026-10')).measurements.length,1);
 await assert.rejects(service.execute('alice',{...original,command:{...original.command,version:3}},at),{code:'IDEMPOTENCY_CONFLICT'});
});

test('KP1 bound outcome requires current target authority and preserves unbound failures',async()=>{
 const store=testStore(),service=new KpiPeriodService(store);await service.execute('pm',create(),at);
 const denied={...save(2,'unbound-stale-001'),command:{...save(2).command,kpiId:202}};
 await assert.rejects(service.execute('alice',denied,at));
 assert.deepEqual(await service.outcome('alice',denied.requestId),{status:'unfinished'});
 await assert.rejects(service.boundOutcome('alice',denied),{code:'FORBIDDEN'});
 const original=save(2,'revoked-terminal-001');await assert.rejects(service.execute('alice',original,at),{code:'CONFLICT'});
 store.updateAccess(access=>{access.teamMemberships=access.teamMemberships.filter(row=>row.memberId!=='alice');});
 await assert.rejects(service.boundOutcome('alice',original),{code:'FORBIDDEN'});
});

test('KP1 new success outcome binds complete normalized envelope',async()=>{
 const store=testStore(),service=new KpiPeriodService(store);const input=create('bound-create-001');
 const result=await service.execute('pm',input,at);
 assert.deepEqual(await service.boundOutcome('pm',input),{status:'completed',requestId:input.requestId,bindingVersion:1,
  commandHash:await envelopeDigest('period',parseKpiPeriodEnvelope(input)),result});
 const changed={...input,cycleId:input.command.id};
 await assert.rejects(service.execute('pm',changed,at),{code:'IDEMPOTENCY_CONFLICT'});
 await assert.rejects(service.boundOutcome('pm',changed),{code:'IDEMPOTENCY_CONFLICT'});
});

test('KP1 legacy success remains readable but cannot prove the new full-envelope binding',async()=>{
 const store=testStore(),service=new KpiPeriodService(store),input=create('new-create-001');
 const result=await service.execute('pm',input,at);
 const existing=await store.transaction(store.scope,tx=>tx.readReceipt('pm',input.requestId));
 assert.ok(existing?.result);
 await store.transaction(store.scope,tx=>tx.writeReceipt('pm','legacy-create-001',{
  hash:existing.hash,action:existing.action,cycleId:existing.cycleId,result:existing.result!}));
 const legacy={...input,requestId:'legacy-create-001'};
 assert.deepEqual(await service.execute('pm',legacy,at),result);
 assert.deepEqual(await service.outcome('pm',legacy.requestId),{status:'completed',result});
 assert.deepEqual(await service.boundOutcome('pm',legacy),{status:'legacy_unbound',requestId:legacy.requestId});
});

test('KP1 terminal rejection rolls back all partial effects before its receipt commits',async()=>{
 const store=testStore(),healthy=new KpiPeriodService(store);await healthy.execute('pm',create(),at);
 const failing:KpiPeriodStore={scope:store.scope,transaction:<T>(scope:string,work:(tx:KpiPeriodTransaction)=>Promise<T>)=>
  store.transaction(scope,tx=>work({...tx,audit:async()=>{throw new DomainError('CONFLICT','Synthetic late conflict.',409);}}))};
 const original=save(1,'late-conflict-001');
 await assert.rejects(new KpiPeriodService(failing).execute('alice',original,at),{code:'CONFLICT'});
 assert.equal((await healthy.detail('alice','cycle-2026-10')).measurements.length,0);
 assert.equal(store.measurementHistory().length,0);assert.equal(store.auditEvents().length,1);
 assert.equal((await healthy.boundOutcome('alice',original)).status,'rejected');
 await assert.rejects(healthy.execute('alice',original,at),{code:'CONFLICT'});
});

test('KP1 failed rejection-receipt write stays unresolved and does not prevent a later same-ID attempt',async()=>{
 const store=testStore(),healthy=new KpiPeriodService(store);await healthy.execute('pm',create(),at);
 const failing:KpiPeriodStore={scope:store.scope,transaction:<T>(scope:string,work:(tx:KpiPeriodTransaction)=>Promise<T>)=>
  store.transaction(scope,tx=>work({...tx,writeReceipt:async()=>{throw Error('RECEIPT_WRITE_FAILED');}}))};
 const original=save(2,'receipt-failure-001');original.command.reason='correction';
 await assert.rejects(new KpiPeriodService(failing).execute('alice',original,at),/RECEIPT_WRITE_FAILED/);
 assert.deepEqual(await healthy.outcome('alice',original.requestId),{status:'unfinished'});
 await healthy.execute('alice',save(1,'first-success-001'),at);
 assert.equal((await healthy.execute('alice',original,at)).version,3);
 assert.equal((await healthy.detail('alice','cycle-2026-10')).measurements.length,2);
});

test('KP1 a manager can recover a bound creation validation without an existing cycle',async()=>{
 const store=testStore(),service=new KpiPeriodService(store);
 const original=create('missing-source-001');original.command.manifest=[{...manifest()[0],kpiId:999}];
 await assert.rejects(service.execute('pm',original,at),{code:'VALIDATION'});
 const outcome=await service.boundOutcome('pm',original);
 assert.equal(outcome.status,'rejected');assert.equal((await service.query('pm')).items.length,0);
 await assert.rejects(service.boundOutcome('alice',original),{code:'FORBIDDEN'});
});
