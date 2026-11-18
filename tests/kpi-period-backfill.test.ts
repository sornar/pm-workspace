import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyAccessState} from '../src/domain/access.ts';
import {member} from './fixtures.ts';
import {applyKpiPeriodCommand} from '../src/domain/kpi-period-engine.ts';
import {previewKpiBackfill} from '../src/domain/kpi-period-backfill.ts';
import type {KpiCycleState,KpiPeriodActorContext,KpiMeasurementInput} from '../src/domain/kpi-period-model.ts';

const at='2026-10-31T17:00:00.000Z';
function context(actorId='alice'):KpiPeriodActorContext {
 const access=emptyAccessState();
 access.cutover={mode:'ENFORCED',version:1,updatedAt:at,updatedBy:'admin'};
 access.workspaceRoles.push({id:'admin',memberId:'admin',role:'WORKSPACE_ADMIN',version:1,createdAt:at,updatedAt:at});
 for(const [id,team,role] of [['alice','TEAM_A','TEAM_MEMBER'],['pm','TEAM_A','TEAM_PM'],['bob','TEAM_B','TEAM_MEMBER']] as const)
  access.teamMemberships.push({id:'role-'+id,memberId:id,teamId:team,role,active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL'});
 return {scope:'kpi-fixture',actor:member(actorId),access,activeTeamIds:['TEAM_A','TEAM_B'],activeMemberIds:['alice','pm','bob','admin']};
}
const certified=(value='4',reason='Correction after certification'):KpiMeasurementInput=>({
 kpiId:101,observation:{inputKey:'monthly',sourceKey:'certified-september',value},
 evidence:{reference:'fixture:validated-input',contentHash:'b'.repeat(64)},attested:true,reason,
});
function cycle(month='2026-09'):KpiCycleState {
 return applyKpiPeriodCommand(null,context('pm'),{type:'CREATE_KPI_CYCLE',id:'cycle-'+month,teamId:'TEAM_A',periodSchemeId:'monthly',
 month,manifest:[{kpiId:101,definitionVersion:1,title:'Visible',unit:'items',aggregation:'SUM',direction:'HIGHER_IS_BETTER',target:'10',weightBps:10000,editorIds:['alice'],
 slots:[{inputKey:'monthly',required:true,sourceContract:'certified monthly source'}]}]},'2026-09-01T02:00:00Z').state;
}
function reviewed() {
 let current=cycle();
 const change=(actorId:string,command:Record<string,unknown>)=>{
  current=applyKpiPeriodCommand(current,context(actorId),{...command,version:current.version},at).state;
 };
 change('alice',{type:'SAVE_KPI_MEASUREMENT',...certified('2','')});
 change('alice',{type:'SUBMIT_KPI_CYCLE'});
 change('pm',{type:'REVIEW_KPI_MEASUREMENT',kpiId:101,inputKey:'monthly',measurementRevision:1});
 return {get current(){return current;},change};
}
const input=(month='2026-09',item=certified())=>({
 teamId:'TEAM_A',periodSchemeId:'monthly',startMonth:month,endMonth:month,
 sources:[{month,measurement:item}],
});
test('KP1 backfill preview reads explicit certified source, finds missing cycle but writes no cycle',()=>{
 const before:KpiCycleState[]=[];
 const preview=previewKpiBackfill(before,context('alice'),input(),at);
 assert.equal(preview.sourceState,'ready');
 assert.equal(preview.items.length,1);
 assert.deepEqual(preview.items.map(item=>item.action),['CREATE_REQUIRED']);
 assert.equal(preview.items[0].cycleId,null);
 assert.deepEqual(before,[]);
 assert.ok(!JSON.stringify(preview).includes('fixture:validated-input'),'No evidence URL in preview');
});
test('KP1 backfill OPEN preview permits a real scoped Save without changing the cycle or measurement revision',()=>{
 const original=cycle(),copy=structuredClone(original);
 const preview=previewKpiBackfill([original],context('alice'),input(),at);
 assert.equal(preview.items[0].action,'SAVE_READY');
 assert.equal(preview.items[0].cycleId,original.id);
 assert.equal(preview.items[0].version,1);
 assert.deepEqual(original,copy);
});
test('KP1 backfill CLOSED preview requires reviewed amendment and retains immutable published revision',()=>{
 const fixture=reviewed();fixture.change('pm',{type:'CLOSE_KPI_CYCLE'});
 const current=fixture.current,old=structuredClone(current);
 const preview=previewKpiBackfill([current],context('alice'),input(),at);
 assert.deepEqual(preview.items.map(item=>item.action),['AMENDMENT_READY']);
 assert.equal(preview.items[0].publishedRevision,1);
 assert.deepEqual(current,old,'Preview never applies the change to published data');
});
test('KP1 backfill IN_REVIEW preview requires Return rather than making an unauthorized edit',()=>{
 const {current}=reviewed();
 const preview=previewKpiBackfill([current],context('alice'),input(),at);
 assert.equal(preview.items[0].action,'RETURN_REQUIRED');
});
test('KP1 backfill rejects hidden team, out-of-range month, source duplicates and missing attestation',()=>{
 assert.throws(()=>previewKpiBackfill([cycle()],context('bob'),input(),at),/FORBIDDEN/);
 assert.throws(()=>previewKpiBackfill([cycle()],context(),{...input(),startMonth:'2026-10'},at),/VALIDATION/);
 assert.throws(()=>previewKpiBackfill([cycle()],context(),{...input(),sources:[...input().sources,...input().sources]},at),/VALIDATION/);
 assert.throws(()=>previewKpiBackfill([cycle()],context(),input('2026-09',{...certified(),attested:false}),at),/VALIDATION/);
});
