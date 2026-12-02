import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyAccessState} from '../src/domain/access.ts';
import {member} from './fixtures.ts';
import {MemoryKpiPeriodStore,type KpiPeriodStore} from '../server/kpi-period-store.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import type {CutoverAdmission,KpiWriteIntent} from '../server/write-cutover.ts';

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

test('Period requires a native authorized receipt and reserves before claiming a new write',async()=>{
  const fixture=testStore();
  const native=new KpiPeriodService(fixture),created=create();
  const first=await native.execute('pm',created,at);
  const trail:Array<[string,KpiWriteIntent]>=[];
  let transactionActive=false;
  let outcomeChecks=0;
  let decision:CutoverAdmission='committed';
  const store:KpiPeriodStore={
    scope:fixture.scope,
    cutover:{
      reserve:async intent=>{assert.equal(transactionActive,false);trail.push(['reserve',intent]);return decision;},
      missingOutcomeHeld:async lane=>{assert.equal(transactionActive,false);assert.equal(lane,'period');outcomeChecks++;return true;},
    },
    transaction:(scope,work)=>fixture.transaction(scope,async tx=>{
      transactionActive=true;
      let claimed=false;
      try{
        return await work({...tx,
          claimWrite:async intent=>{claimed=true;trail.push(['claim',intent]);},
          writeCycle:async cycle=>{assert.equal(claimed,true);return tx.writeCycle(cycle);},
        });
      }finally{transactionActive=false;}
    }),
  };
  const service=new KpiPeriodService(store),input=save(1,'guarded-period-save');
  assert.deepEqual(await service.execute('pm',created,at),first);
  assert.deepEqual(await service.outcome('pm',created.requestId),{status:'completed',result:first});
  await assert.rejects(()=>service.execute('bob',input,at),/FORBIDDEN/);
  const memberCreate={requestId:'unauthorized-create',command:{...created.command,id:'another-period'}};
  await assert.rejects(()=>service.execute('alice',memberCreate,at),/FORBIDDEN/);
  await assert.rejects(()=>service.outcome('alice',input.requestId,'wrong-subject'),/FORBIDDEN/);
  assert.deepEqual(trail,[]);
  assert.equal(outcomeChecks,0);
  await assert.rejects(()=>service.execute('alice',input,at),{code:'WRITE_CUTOVER_HELD',status:503});
  await assert.rejects(()=>service.outcome('alice',input.requestId),{code:'WRITE_CUTOVER_HELD',status:503});
  assert.equal(outcomeChecks,1);
  assert.equal(fixture.measurementHistory().length,0);
  trail.length=0;
  decision='reserved';
  const result=await service.execute('alice',input,at);
  assert.equal(trail.length,2);
  const receipt=await fixture.transaction(fixture.scope,tx=>tx.readReceipt('alice',input.requestId));
  const intent={lane:'period',actorId:'alice',requestId:input.requestId,digest:receipt?.hash};
  assert.deepEqual(trail,[['reserve',intent],['claim',intent]]);
  assert.deepEqual(await service.outcome('alice',input.requestId),{status:'completed',result});
  assert.equal(fixture.measurementHistory().length,1);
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
