import test from 'node:test';
import assert from 'node:assert/strict';
import {
 createAnnualCostSavingDraft,submitAnnualActual,reviewAnnualActual,annualCostSavingScoreInput,
} from '../src/domain/kpi-annual-goal.ts';
import {aggregateKpiMeasurements,calculateKpiScorecard} from '../src/domain/kpi-period-calculations.ts';

const config=()=>({
 kpiId:101,teamId:'TEAM_A',portfolioId:'PORTFOLIO_A',weightBps:4000,
 pmId:'pm',dataOwnerId:'owner',year:2026 as const,unit:'THB' as const,
 title:'Cost Saving' as const,target:'20000000' as const,
 direction:'HIGHER_IS_BETTER' as const,targetEvidence:{reference:'fixture:approved-goal-setting',contentHash:'a'.repeat(64),recordedBy:'pm',recordedAt:'2026-10-14T09:00:00+07:00'},
});
const recordedAt='2026-12-31T17:00:00+07:00';
const actual=(value:string,reason='')=>({
 actual:value,evidenceRef:'fixture:annual-certificate',recordedAt,reason,
});

test('B01/B02 create annual 2026 Cost Saving only with an identified PM, Team and evidence',()=>{
 const input=config(),draft=createAnnualCostSavingDraft(input,'pm');
 assert.equal(draft.version,1);
 assert.equal(draft.definition.target,'20000000');
 assert.deepEqual(draft.revisions,[]);
 assert.equal(draft.publishedRevision,null);
 assert.equal(draft.definition.year,2026);
 input.targetEvidence.reference='changed-after-creation';
 assert.equal(draft.definition.targetEvidence.reference,'fixture:approved-goal-setting');
 assert.equal(draft.definition.targetEvidence.contentHash,'a'.repeat(64));
 assert.equal(draft.definition.targetEvidence.recordedBy,'pm');
 assert.throws(()=>createAnnualCostSavingDraft(config(),'owner'),/PM|authorized/i);
 assert.throws(()=>createAnnualCostSavingDraft({...config(),teamId:''},'pm'),/Team|mapping/i);
 assert.throws(()=>createAnnualCostSavingDraft({...config(),kpiId:0},'pm'),/KPI|ID/i);
 assert.throws(()=>createAnnualCostSavingDraft({...config(),targetEvidence:{...config().targetEvidence,reference:''}},'pm'),/evidence|reference/i);
 assert.throws(()=>createAnnualCostSavingDraft({...config(),targetEvidence:{...config().targetEvidence,contentHash:'bad'}},'pm'),/hash|evidence/i);
 assert.throws(()=>createAnnualCostSavingDraft({...config(),targetEvidence:{...config().targetEvidence,recordedBy:'owner'}},'pm'),/recorded|PM|evidence/i);
 assert.throws(()=>createAnnualCostSavingDraft({...config(),targetEvidence:{...config().targetEvidence,recordedAt:'2026-10-14'}},'pm'),/timestamp|timezone|evidence/i);
 assert.throws(()=>createAnnualCostSavingDraft({...config(),year:2027 as 2026},'pm'),/2026|year/i);
 assert.throws(()=>createAnnualCostSavingDraft({...config(),pmId:'owner'},'owner'),/independent|owner/i);
});

test('B03 Data Owner enters a single annual Actual with evidence, distinct PM approves',()=>{
 const draft=createAnnualCostSavingDraft(config(),'pm');
 assert.deepEqual(annualCostSavingScoreInput(draft).aggregate,{state:'MISSING',actual:null,exact:null});
 const pending=submitAnnualActual(draft,'owner',actual('12000000'),draft.version);
 assert.equal(pending.version,2);
 assert.equal(pending.revisions[0].status,'PENDING');
 assert.equal(pending.publishedRevision,null);
 assert.equal(annualCostSavingScoreInput(pending).accepted,false);
 assert.deepEqual(draft.revisions,[]);
 assert.throws(()=>submitAnnualActual(draft,'pm',actual('12000000'),1),/Data Owner|FORBIDDEN/i);
 assert.throws(()=>reviewAnnualActual(pending,'owner',1,true,'2027-01-02T09:00:00+07:00',pending.version),/PM|independent|FORBIDDEN/i);
 const approved=reviewAnnualActual(pending,'pm',1,true,'2027-01-02T09:00:00+07:00',pending.version);
 assert.equal(approved.publishedRevision,1);
 assert.equal(approved.revisions[0].status,'APPROVED');
 assert.equal(approved.revisions[0].reviewedBy,'pm');
 assert.equal(annualCostSavingScoreInput(approved).aggregate.actual,12000000);
 assert.equal(annualCostSavingScoreInput(approved).accepted,true);
});

test('B04 corrections require reason and preserve prior approved Actual until independent PM reapproval',()=>{
 const open=createAnnualCostSavingDraft(config(),'pm');
 const first=submitAnnualActual(open,'owner',actual('12000000'),1);
 const published=reviewAnnualActual(first,'pm',1,true,'2027-01-02T09:00:00+07:00',2);
 assert.throws(()=>submitAnnualActual(published,'owner',actual('14000000'),3),/reason|correction/i);
 const corrected=submitAnnualActual(published,'owner',actual('14000000','Year-end reconciliation'),3);
 assert.equal(corrected.publishedRevision,1);
 assert.equal(corrected.revisions[1].supersedesRevision,1);
 assert.equal(corrected.revisions[1].status,'PENDING');
 assert.equal(annualCostSavingScoreInput(corrected).aggregate.actual,12000000);
 assert.throws(()=>reviewAnnualActual(corrected,'pm',1,true,'2027-01-03T09:00:00+07:00',4),/revision|pending|conflict/i);
 assert.equal(published.revisions.length,1);
 const final=reviewAnnualActual(corrected,'pm',2,true,'2027-01-03T09:00:00+07:00',4);
 assert.equal(final.publishedRevision,2);
 assert.equal(final.revisions[0].actual,'12000000');
 assert.equal(final.revisions[1].actual,'14000000');
 assert.equal(annualCostSavingScoreInput(final).aggregate.actual,14000000);
});

test('B04 rejected correction does not overwrite existing published revision and enforces optimistic version',()=>{
 const d=createAnnualCostSavingDraft(config(),'pm');
 const p=submitAnnualActual(d,'owner',actual('12000000'),1);
 const a=reviewAnnualActual(p,'pm',1,true,'2027-01-02T09:00:00+07:00',2);
 const c=submitAnnualActual(a,'owner',actual('14000000','Correction'),3);
 assert.throws(()=>reviewAnnualActual(c,'pm',2,true,'2027-01-03T09:00:00+07:00',3),/version|conflict/i);
 assert.throws(()=>submitAnnualActual(c,'owner',actual('15000000','Concurrent'),4),/pending|review/i);
 const rejected=reviewAnnualActual(c,'pm',2,false,'2027-01-03T09:00:00+07:00',4,'Incorrect source');
 assert.equal(rejected.publishedRevision,1);
 assert.equal(rejected.revisions[1].status,'REJECTED');
 assert.equal(annualCostSavingScoreInput(rejected).aggregate.actual,12000000);
});

test('B05 portfolio weighting reuses exact KPI scorer; unmapped/unfinished members cannot yield a final score',()=>{
 const definition=createAnnualCostSavingDraft(config(),'pm');
 const second={kpiId:202,weightBps:6000,
  aggregate:aggregateKpiMeasurements('SUM',[{inputKey:'fixture',sourceKey:'fixture:quality',value:'100'}]),
  target:'100',direction:'HIGHER_IS_BETTER' as const,accepted:true};
 const before=calculateKpiScorecard([annualCostSavingScoreInput(definition),second]);
 assert.equal(before.finalScore,null);
 assert.equal(before.scoreCoverageBps,6000);
 const pending=submitAnnualActual(definition,'owner',actual('12000000'),1);
 const approved=reviewAnnualActual(pending,'pm',1,true,'2027-01-02T09:00:00+07:00',2);
 const after=calculateKpiScorecard([annualCostSavingScoreInput(approved),second]);
 assert.equal(after.finalScore,84);
 assert.equal(after.scoreCoverageBps,10000);
 assert.throws(()=>calculateKpiScorecard([annualCostSavingScoreInput(approved)]),/weight/i);
 assert.throws(()=>calculateKpiScorecard([annualCostSavingScoreInput(approved),{...second,kpiId:101}]),/duplicate|KPI/i);
});

test('B03 preserves recorded zero separately from missing and rejects invalid or missing evidence',()=>{
 const draft=createAnnualCostSavingDraft(config(),'pm');
 assert.throws(()=>submitAnnualActual(draft,'owner',{...actual('1'),evidenceRef:''},1),/evidence/i);
 assert.throws(()=>submitAnnualActual(draft,'owner',actual('-1'),1),/quantity|decimal|value/i);
 assert.throws(()=>submitAnnualActual(draft,'owner',{...actual('1'),recordedAt:'2026-12-31'},1),/timestamp|timezone/i);
 const zero=submitAnnualActual(draft,'owner',actual('0'),1);
 const accepted=reviewAnnualActual(zero,'pm',1,true,'2027-01-02T09:00:00+07:00',2);
 assert.equal(annualCostSavingScoreInput(accepted).aggregate.state,'RECORDED');
 assert.equal(annualCostSavingScoreInput(accepted).aggregate.actual,0);
});
