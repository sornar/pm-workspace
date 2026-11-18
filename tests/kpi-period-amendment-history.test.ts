import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyAccessState} from '../src/domain/access.ts';
import type {KpiCyclePublication,KpiCycleState,KpiMeasurementRevision} from '../src/domain/kpi-period-model.ts';
import {MemoryKpiPeriodStore,type KpiPeriodAudit,type KpiPeriodReceipt} from '../server/kpi-period-store.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import {member} from './fixtures.ts';

const id='acceptance-period-amendment',teamId='TEAM_A';
const at='2026-10-20T03:00:00Z',end='2026-10-31T17:00:00.000Z';
const requestHash='469d9160b3968073e559ead228e0fef0343ccada77df7d08a13fb55df10143c6';
type Ledger={cycles:Record<string,KpiCycleState>;receipts:Record<string,KpiPeriodReceipt>;audit:KpiPeriodAudit[];
 measurements:Array<{cycleId:string;row:KpiMeasurementRevision}>;publications:Array<{cycleId:string;row:KpiCyclePublication}>};
function snapshot(store:MemoryKpiPeriodStore):Ledger {
 const descriptor=Object.getOwnPropertyDescriptor(store,'state');
 assert.ok(descriptor&&Object.hasOwn(descriptor,'value'),'synthetic ledger must be observable');
 return structuredClone(descriptor.value) as Ledger;
}
const change=(value:string)=>({kpiId:101,observation:{inputKey:'monthly',sourceKey:'synthetic-amendment',value},
 evidence:{reference:'fixture:amendment',contentHash:'a'.repeat(64)},attested:true,reason:'Corrected synthetic source'});
const amendment=()=>({requestId:'amend-request-01',cycleId:id,command:{type:'REQUEST_KPI_AMENDMENT',version:5,
 reason:'Correct synthetic source',changes:[change('80')]}});
const decision=(requestId:string,approved:boolean)=>({requestId,cycleId:id,command:{type:'DECIDE_KPI_AMENDMENT',version:6,
 amendmentId:'amendment-6',approved,reason:approved?'Independent approval':'Independent rejection'}});
const code=(expected:string)=>(error:unknown)=>typeof error==='object'&&error!==null&&'code' in error&&(error as {code?:unknown}).code===expected;
function receipt(ledger:Ledger,actor:string,requestId:string){return ledger.receipts[JSON.stringify([actor,requestId])];}
function assertAudit(ledger:Ledger,requestId:string,actorId:string,action:string,beforeVersion:number,afterVersion:number){
 const found=ledger.audit.filter(event=>event.requestId===requestId);
 assert.deepEqual(found,[{scope:'synthetic-amendment-workspace',cycleId:id,requestId,actorId,action,beforeVersion,afterVersion,at:end}]);
}
function assertOriginalPublication(ledger:Ledger,original:KpiCyclePublication){
 assert.deepEqual(ledger.cycles[id].publications[0],original);
 assert.deepEqual(ledger.publications[0],{cycleId:id,row:original});
}
async function closedFixture(){
 const access=emptyAccessState();access.cutover={mode:'ENFORCED',version:1,updatedAt:at,updatedBy:'admin'};
 for(const [name,role] of [['alice','TEAM_MEMBER'],['pm','TEAM_PM']] as const)access.teamMemberships.push({id:'amend-'+name,memberId:name,teamId,role,active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL'});
 for(const [name,otherTeam,role] of [['charlie',teamId,'TEAM_MEMBER'],['bob','TEAM_B','TEAM_PM'],['inactive',teamId,'TEAM_PM'],['pm2',teamId,'TEAM_PM']] as const)access.teamMemberships.push({id:'amend-'+name,memberId:name,teamId:otherTeam,role,active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL'});
 const store=new MemoryKpiPeriodStore({scope:'synthetic-amendment-workspace',members:[member('alice'),member('pm'),member('pm2'),member('charlie'),member('bob'),{...member('inactive'),active:false}],access,
  activeTeamIds:[teamId,'TEAM_B'],kpis:[{id:101,teamId,title:'Synthetic amendment',unit:'%',definitionVersion:1,target:'100'}]});
 const service=new KpiPeriodService(store);
 const create={type:'CREATE_KPI_CYCLE',id,teamId,periodSchemeId:'synthetic-amendment',month:'2026-10',manifest:[{kpiId:101,definitionVersion:1,
  title:'Synthetic amendment',unit:'%',target:'100',weightBps:10000,direction:'HIGHER_IS_BETTER',aggregation:'SUM',editorIds:['alice'],
  slots:[{inputKey:'monthly',required:true,sourceContract:'synthetic-required'}]}]};
 const commands:Array<[string,string,unknown,string]>=[
  ['pm','amend-create-01',create,at],
  ['alice','amend-save-01',{type:'SAVE_KPI_MEASUREMENT',version:1,...change('100')},at],
  ['alice','amend-submit-01',{type:'SUBMIT_KPI_CYCLE',version:2},at],
  ['pm','amend-review-01',{type:'REVIEW_KPI_MEASUREMENT',version:3,kpiId:101,inputKey:'monthly',measurementRevision:1},at],
  ['pm','amend-close-01',{type:'CLOSE_KPI_CYCLE',version:4},end]
 ];
 for(const [actor,requestId,command,now] of commands)await service.execute(actor,{requestId,cycleId:id,command},now);
 return {store,service};
}

// These service-level checks use only the synthetic memory store; they are not
// an independent observer, PostgreSQL evidence or Production acceptance.
test('pending amendment preserves original publication and binds one replayable request',async()=>{
 const {store,service}=await closedFixture(),before=snapshot(store),cycle=before.cycles[id];
 assert.equal(cycle.status,'CLOSED');assert.equal(cycle.version,5);assert.equal(cycle.publishedRevision,1);
 assert.equal(cycle.publications.length,1);assert.equal(cycle.publications[0].summary.scorecard.finalScore,100);
 assert.equal(cycle.publications[0].publishedBy,'pm');assert.equal(before.measurements.length,1);
 assert.equal(before.publications.length,1);assert.equal(before.audit.length,5);assert.equal(Object.keys(before.receipts).length,5);
 const history=await service.history('alice',id,'sub-alice');
 assert.equal(history.items.length,1);assert.equal(history.items[0].revision,1);
 assert.deepEqual((await service.history('charlie',id,'sub-charlie')).items,history.items);
 const original=structuredClone(cycle.publications[0]),envelope=amendment(),unchanged=structuredClone(envelope);
 assert.deepEqual(await service.execute('alice',envelope,end),{id,version:6});assert.deepEqual(envelope,unchanged);
 const pending=snapshot(store),next=pending.cycles[id],row=next.amendments[0];
 assert.equal(next.status,'CLOSED');assert.equal(next.version,6);assert.equal(next.workingRevision,1);assert.equal(next.publishedRevision,1);
 assert.equal(next.amendments.length,1);assert.deepEqual({id:row.id,status:row.status,requestedBy:row.requestedBy,decidedBy:row.decidedBy,originalPublishedRevision:row.originalPublishedRevision},
  {id:'amendment-6',status:'PENDING',requestedBy:'alice',decidedBy:null,originalPublishedRevision:1});
 assert.deepEqual(row.changes,[change('80')]);assertOriginalPublication(pending,original);
 assert.deepEqual(pending.measurements,before.measurements);assert.deepEqual(next.measurements,cycle.measurements);
 assert.deepEqual(pending.publications,before.publications);assert.deepEqual(pending.audit.slice(0,-1),before.audit);
 assert.equal(Object.keys(pending.receipts).length,6);assertAudit(pending,'amend-request-01','alice','REQUEST_KPI_AMENDMENT',5,6);
 const recorded=receipt(pending,'alice','amend-request-01');assert.equal(recorded.action,'REQUEST_KPI_AMENDMENT');
 assert.deepEqual(recorded.binding,{version:1,commandHash:requestHash});assert.deepEqual(recorded.result,{id,version:6});
 assert.deepEqual(await service.execute('alice',envelope,end),{id,version:6});assert.deepEqual(snapshot(store),pending);
 await assert.rejects(service.execute('alice',{...envelope,command:{...envelope.command,reason:'Different request'}},end),code('IDEMPOTENCY_CONFLICT'));
 assert.deepEqual(snapshot(store),pending);
 await assert.rejects(service.execute('alice',decision('amend-self-01',true),end),code('FORBIDDEN'));
 assert.deepEqual(snapshot(store),pending);
 await assert.rejects(service.execute('charlie',decision('amend-nonmanager-01',true),end),code('FORBIDDEN'));
 assert.deepEqual(snapshot(store),pending);
 await assert.rejects(service.execute('bob',decision('amend-cross-team-01',true),end),code('FORBIDDEN'));
 assert.deepEqual(snapshot(store),pending);
 await assert.rejects(service.execute('inactive',decision('amend-inactive-01',true),end),code('FORBIDDEN'));
 assert.deepEqual(snapshot(store),pending);
 await assert.rejects(service.execute('alice',envelope,end,'sub-bob'),code('FORBIDDEN'));
 assert.deepEqual(snapshot(store),pending);
 assert.deepEqual((await service.history('alice',id,'sub-alice')).items,history.items);
 await assert.rejects(service.history('bob',id,'sub-bob'),code('FORBIDDEN'));
 assert.deepEqual(snapshot(store),pending);
});

test('approved and rejected amendments retain immutable publication history',async()=>{
 const approved=await closedFixture(),original=snapshot(approved.store),publication=structuredClone(original.cycles[id].publications[0]);
 await approved.service.execute('alice',amendment(),end);
 const pending=snapshot(approved.store);
 assert.deepEqual(await approved.service.execute('pm',decision('amend-approve-01',true),end),{id,version:7});
 const opened=snapshot(approved.store),cycle=opened.cycles[id];
 assert.equal(cycle.status,'OPEN');assert.equal(cycle.version,7);assert.equal(cycle.workingRevision,2);assert.equal(cycle.publishedRevision,1);
 assert.equal(cycle.amendments[0].status,'ACCEPTED');assert.equal(cycle.amendments[0].requestedBy,'alice');assert.equal(cycle.amendments[0].decidedBy,'pm');
 assertOriginalPublication(opened,publication);assert.deepEqual(opened.publications,pending.publications);
 assert.deepEqual(opened.measurements[0],pending.measurements[0]);assert.equal(opened.measurements.length,2);
 assert.deepEqual(opened.measurements[1].row,cycle.measurements[1]);
 assert.deepEqual({revision:cycle.measurements[1].revision,workingRevision:cycle.measurements[1].workingRevision,recordedBy:cycle.measurements[1].recordedBy,value:cycle.measurements[1].observation.value},
  {revision:2,workingRevision:2,recordedBy:'alice',value:'80'});
 assertAudit(opened,'amend-approve-01','pm','DECIDE_KPI_AMENDMENT',6,7);
 assert.deepEqual(receipt(opened,'pm','amend-approve-01').result,{id,version:7});
 assert.deepEqual(await approved.service.execute('pm',decision('amend-approve-01',true),end),{id,version:7});assert.deepEqual(snapshot(approved.store),opened);
 const alteredDecision=decision('amend-approve-01',true);alteredDecision.command.reason='Different approval';
 await assert.rejects(approved.service.execute('pm',alteredDecision,end),code('IDEMPOTENCY_CONFLICT'));assert.deepEqual(snapshot(approved.store),opened);
 await assert.rejects(approved.service.execute('pm',{requestId:'premature-close',cycleId:id,command:{type:'CLOSE_KPI_CYCLE',version:7}},end),code('INVALID_STATE'));
 assert.deepEqual(snapshot(approved.store),opened);
 assert.deepEqual(await approved.service.execute('alice',amendment(),end),{id,version:6});assert.deepEqual(snapshot(approved.store),opened);
 await approved.service.execute('alice',{requestId:'amend-resubmit-01',cycleId:id,command:{type:'SUBMIT_KPI_CYCLE',version:7}},end);
 await approved.service.execute('pm',{requestId:'amend-review-02',cycleId:id,command:{type:'REVIEW_KPI_MEASUREMENT',version:8,kpiId:101,inputKey:'monthly',measurementRevision:2}},end);
 await approved.service.execute('pm',{requestId:'amend-reclose-01',cycleId:id,command:{type:'CLOSE_KPI_CYCLE',version:9}},end);
 const republished=snapshot(approved.store),final=republished.cycles[id];
 assert.equal(final.status,'CLOSED');assert.equal(final.version,10);assert.equal(final.publishedRevision,2);
 assert.equal(final.publications.length,2);assert.equal(republished.publications.length,2);assertOriginalPublication(republished,publication);
 assert.equal(final.publications[1].revision,2);assert.equal(final.publications[1].summary.scorecard.finalScore,80);
 assert.deepEqual(republished.publications[1],{cycleId:id,row:final.publications[1]});
 assertAudit(republished,'amend-reclose-01','pm','CLOSE_KPI_CYCLE',9,10);
 assert.deepEqual(receipt(republished,'pm','amend-reclose-01').result,{id,version:10});
 assert.deepEqual((await approved.service.history('alice',id,'sub-alice')).items.map(item=>item.revision),[2,1]);

 const rejected=await closedFixture(),rejectedBefore=snapshot(rejected.store),rejectedPublication=structuredClone(rejectedBefore.cycles[id].publications[0]);
 await rejected.service.execute('alice',amendment(),end);
 const rejectionPending=snapshot(rejected.store);
 assert.deepEqual(await rejected.service.execute('pm',decision('amend-reject-01',false),end),{id,version:7});
 const denied=snapshot(rejected.store),deniedCycle=denied.cycles[id];
 assert.equal(deniedCycle.status,'CLOSED');assert.equal(deniedCycle.version,7);assert.equal(deniedCycle.workingRevision,1);assert.equal(deniedCycle.publishedRevision,1);
 assert.equal(deniedCycle.amendments[0].status,'REJECTED');assert.equal(deniedCycle.amendments[0].requestedBy,'alice');assert.equal(deniedCycle.amendments[0].decidedBy,'pm');
 assertOriginalPublication(denied,rejectedPublication);assert.deepEqual(denied.publications,rejectionPending.publications);
 assert.deepEqual(denied.measurements,rejectionPending.measurements);assert.deepEqual(deniedCycle.measurements,rejectedBefore.cycles[id].measurements);
 assertAudit(denied,'amend-reject-01','pm','DECIDE_KPI_AMENDMENT',6,7);
 assert.deepEqual(receipt(denied,'pm','amend-reject-01').result,{id,version:7});
 assert.deepEqual((await rejected.service.history('alice',id,'sub-alice')).items.map(item=>item.revision),[1]);
});

test('a Team PM cannot decide their own amendment while another Team PM can',async()=>{
 const {store,service}=await closedFixture();
 assert.deepEqual(await service.execute('pm',amendment(),end),{id,version:6});
 const pending=snapshot(store);
 assert.equal(pending.cycles[id].amendments[0].requestedBy,'pm');
 await assert.rejects(service.execute('pm',decision('manager-self-decision',true),end),code('FORBIDDEN'));
 assert.deepEqual(snapshot(store),pending);
 assert.deepEqual(await service.execute('pm2',decision('other-manager-decision',true),end),{id,version:7});
 const decided=snapshot(store).cycles[id].amendments[0];
 assert.equal(decided.status,'ACCEPTED');assert.equal(decided.decidedBy,'pm2');
});
