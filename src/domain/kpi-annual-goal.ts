import type {KpiDecimal,KpiScoreInput} from './kpi-period-model.ts';
import {
 aggregateKpiMeasurements,kpiTimestampMilliseconds,validateKpiQuantity,
} from './kpi-period-calculations.ts';

/** Local-only B01–B05 domain draft. It is not wired to current KPI rows or production storage. */
export interface AnnualCostSavingDefinition {
 kpiId:number;
 teamId:string;
 portfolioId:string;
 weightBps:number;
 pmId:string;
 dataOwnerId:string;
 year:2026;
 unit:'THB';
 title:'Cost Saving';
 target:'20000000';
 direction:'HIGHER_IS_BETTER';
 targetEvidence:{reference:string;contentHash:string;recordedBy:string;recordedAt:string};
}
export interface AnnualActualRevision {
 revision:number;
 supersedesRevision:number|null;
 actual:KpiDecimal;
 evidenceRef:string;
 reason:string;
 recordedBy:string;
 recordedAt:string;
 status:'PENDING'|'APPROVED'|'REJECTED';
 reviewedBy:string|null;
 reviewedAt:string|null;
 decisionReason:string|null;
}
export interface AnnualCostSavingDraft {
 definition:AnnualCostSavingDefinition;
 version:number;
 revisions:AnnualActualRevision[];
 publishedRevision:number|null;
}

function required(value:unknown,label:string):string {
 if(typeof value!=='string'||!value.trim()||value.length>2000||[...value].some(char=>char.charCodeAt(0)<32))
  throw new RangeError(label+' mapping or evidence is required.');
 return value.trim();
}
function checkVersion(draft:AnnualCostSavingDraft,expectedVersion:number):void {
 if(!Number.isSafeInteger(expectedVersion)||draft.version!==expectedVersion)
  throw new RangeError('Annual Goal revision version conflict.');
}
export function createAnnualCostSavingDraft(definition:AnnualCostSavingDefinition,actorId:string):AnnualCostSavingDraft {
 if(!definition||!Number.isSafeInteger(definition.kpiId)||definition.kpiId<1)
  throw new RangeError('KPI ID mapping is required.');
 required(definition.teamId,'Team');
 required(definition.portfolioId,'Portfolio');
 const pmId=required(definition.pmId,'PM');
 const dataOwnerId=required(definition.dataOwnerId,'Data Owner');
 if(pmId===dataOwnerId)throw new RangeError('Independent PM and Data Owner identities are required.');
 if(actorId!==pmId)throw new RangeError('Only the configured PM can enter a Goal Setting target.');
 if(definition.year!==2026||definition.unit!=='THB'||definition.title!=='Cost Saving'
  ||definition.direction!=='HIGHER_IS_BETTER'||definition.target!=='20000000')
  throw new RangeError('Confirmed 2026 Cost Saving THB 20,000,000 Goal Setting contract required.');
 if(!Number.isSafeInteger(definition.weightBps)||definition.weightBps<1||definition.weightBps>10000)
  throw new RangeError('Approved Portfolio KPI weight mapping is required.');
 const evidence=definition.targetEvidence;
 if(!evidence||typeof evidence!=='object')throw new RangeError('Target evidence contract is required.');
 required(evidence.reference,'Target evidence reference');
 if(typeof evidence.contentHash!=='string'||!/^[a-f0-9]{64}$/i.test(evidence.contentHash))
  throw new RangeError('Target evidence content hash must be SHA-256 hex.');
 if(evidence.recordedBy!==actorId)throw new RangeError('Target evidence must be recorded by the configured PM.');
 kpiTimestampMilliseconds(evidence.recordedAt);
 return {definition:structuredClone(definition),version:1,revisions:[],publishedRevision:null};
}
export function submitAnnualActual(
 draft:AnnualCostSavingDraft,actorId:string,
 input:{actual:KpiDecimal;evidenceRef:string;recordedAt:string;reason?:string},
 expectedVersion:number,
):AnnualCostSavingDraft {
 checkVersion(draft,expectedVersion);
 if(actorId!==draft.definition.dataOwnerId)throw new RangeError('Only the Data Owner can enter Annual Actual.');
 if(draft.revisions.at(-1)?.status==='PENDING')throw new RangeError('Pending annual revision must be reviewed first.');
 const actual=validateKpiQuantity(input.actual);
 const evidenceRef=required(input.evidenceRef,'Actual evidence');
 const reason=input.reason?.trim()??'';
 if(draft.revisions.length)required(reason,'Annual correction reason');
 else if(input.reason)required(input.reason,'Actual reason');
 kpiTimestampMilliseconds(input.recordedAt);
 const result=structuredClone(draft);
 result.revisions.push({revision:result.revisions.length+1,supersedesRevision:result.publishedRevision,
  actual,evidenceRef,reason,recordedAt:input.recordedAt,recordedBy:actorId,status:'PENDING',
  reviewedBy:null,reviewedAt:null,decisionReason:null});
 result.version++;
 return result;
}
export function reviewAnnualActual(
 draft:AnnualCostSavingDraft,actorId:string,revision:number,approved:boolean,
 reviewedAt:string,expectedVersion:number,decisionReason='',
):AnnualCostSavingDraft {
 checkVersion(draft,expectedVersion);
 if(actorId!==draft.definition.pmId||actorId===draft.definition.dataOwnerId)
  throw new RangeError('Independent configured PM approval is required.');
 if(typeof approved!=='boolean')throw new RangeError('Explicit PM approval decision required.');
 const source=draft.revisions.at(-1);
 if(!source||source.revision!==revision||source.status!=='PENDING')
  throw new RangeError('Annual revision is not the current pending revision.');
 if(kpiTimestampMilliseconds(reviewedAt)<kpiTimestampMilliseconds(source.recordedAt))
  throw new RangeError('Review timestamp cannot precede annual entry.');
 if(!approved)required(decisionReason,'Rejection reason');
 const result=structuredClone(draft),row=result.revisions.at(-1)!;
 row.status=approved?'APPROVED':'REJECTED';
 row.reviewedBy=actorId;
 row.reviewedAt=reviewedAt;
 row.decisionReason=decisionReason.trim()||null;
 if(approved)result.publishedRevision=row.revision;
 result.version++;
 return result;
}
/** Publication-only score input. Portfolio weighting uses existing exact KP1 scorecard math. */
export function annualCostSavingScoreInput(draft:AnnualCostSavingDraft):KpiScoreInput {
 const source=draft.revisions.find(row=>row.revision===draft.publishedRevision&&row.status==='APPROVED');
 const aggregate=aggregateKpiMeasurements('SUM',source?[{
  inputKey:'annual:'+draft.definition.year,sourceKey:'approved:annual:'+draft.definition.kpiId,value:source.actual,
 }]:[]);
 return {kpiId:draft.definition.kpiId,weightBps:draft.definition.weightBps,
  aggregate,target:draft.definition.target,direction:draft.definition.direction,accepted:Boolean(source)};
}
