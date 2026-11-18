import {actorScope} from './access.ts';
import {kpiCycleSummary,kpiPeriodCapabilities} from './kpi-period-engine.ts';
import type {KpiCycleState,KpiCycleSummary,KpiCycleDefinition,KpiPeriodActorContext,KpiPeriodCommand} from './kpi-period-model.ts';

export interface KpiPeriodQuery {teamId?:string;month?:string;limit?:number;offset?:number;}
export interface KpiPeriodEnvelope {requestId:string;cycleId?:string;command:KpiPeriodCommand;}
export type KpiPeriodOutcome={status:'completed';result:{id:string;version:number}}|{status:'unfinished'};
export type KpiPeriodBoundOutcome=
 |{status:'unfinished'|'legacy_unbound';requestId:string;actorId:string;workspaceId:string}
 |{status:'completed';requestId:string;actorId:string;workspaceId:string;bindingVersion:1;commandHash:string;result:{id:string;version:number}}
 |{status:'rejected';requestId:string;actorId:string;workspaceId:string;bindingVersion:1;commandHash:string;error:{code:string;status:number}};
export type KpiPeriodCapabilities=ReturnType<typeof kpiPeriodCapabilities>;
export interface KpiPeriodCard {
 id:string;teamId:string;periodSchemeId:string;period:KpiCycleState['period'];status:KpiCycleState['status'];
 version:number;workingRevision:number;publishedRevision:number|null;updatedAt:string;
 capabilities:KpiPeriodCapabilities;requiredSlots:number;acceptedRequiredSlots:number;
 scorecard:KpiCycleSummary['scorecard'];
}
export interface KpiPeriodList {items:KpiPeriodCard[];total:number;limit:number;offset:number;checkedAt:string;sourceState:'ready';}
export interface KpiPeriodRow extends Pick<KpiCycleDefinition,'kpiId'|'definitionVersion'|'title'|'unit'|'aggregation'|'direction'|'target'|'weightBps'> {
 aggregate:KpiCycleSummary['rows'][number]['aggregate'];accepted:boolean;excluded:boolean;
 missingInputs:number;unattestedInputs:number;unreviewedInputs:number;
}
export interface KpiPeriodPublication {
 revision:number;publishedAt:string;formulaVersion:'kp1-v1';
 rows:KpiPeriodRow[];requiredSlots:number;acceptedRequiredSlots:number;scorecard:KpiCycleSummary['scorecard'];
}
export interface KpiPeriodDetail extends KpiPeriodCard {
 rows:KpiPeriodRow[];published:KpiPeriodPublication|null;pendingAmendment:boolean;
 checkedAt:string;sourceState:'ready';
}
export interface KpiPeriodHistory {cycleId:string;items:KpiPeriodPublication[];checkedAt:string;sourceState:'ready';}

function rows(manifest:KpiCycleDefinition[],summary:KpiCycleSummary):KpiPeriodRow[]{
 return manifest.map(definition=>{
  const row=summary.rows.find(item=>item.kpiId===definition.kpiId);
  if(!row)throw Error('KPI period summary does not match its manifest.');
  const {kpiId,definitionVersion,title,unit,aggregation,direction,target,weightBps}=definition;
  return {kpiId,definitionVersion,title,unit,aggregation,direction,target,weightBps,
   aggregate:structuredClone(row.aggregate),accepted:row.accepted,excluded:Boolean(row.exclusion),
   missingInputs:row.missingInputKeys.length,unattestedInputs:row.unattestedInputKeys.length,
   unreviewedInputs:row.unreviewedInputKeys.length};
 });
}
/** Allowlisted summaries never serialize source references, editor identities or private audit text. */
export function kpiPeriodCard(cycle:KpiCycleState,ctx:KpiPeriodActorContext,summary=kpiCycleSummary(cycle)):KpiPeriodCard {
 return {id:cycle.id,teamId:cycle.teamId,periodSchemeId:cycle.periodSchemeId,period:structuredClone(cycle.period),
  status:cycle.status,version:cycle.version,workingRevision:cycle.workingRevision,publishedRevision:cycle.publishedRevision,
  updatedAt:cycle.updatedAt,capabilities:kpiPeriodCapabilities(actorScope(ctx.access,ctx.actor),cycle.teamId,
   cycle.manifest.flatMap(row=>row.editorIds),ctx.access?.cutover?.mode??'COMPATIBILITY'),
  requiredSlots:summary.requiredSlots,acceptedRequiredSlots:summary.acceptedRequiredSlots,scorecard:structuredClone(summary.scorecard)};
}
function publication(value:KpiCycleState['publications'][number]):KpiPeriodPublication {
 return {revision:value.revision,publishedAt:value.publishedAt,formulaVersion:value.formulaVersion,
  rows:rows(value.manifest,value.summary),requiredSlots:value.summary.requiredSlots,
  acceptedRequiredSlots:value.summary.acceptedRequiredSlots,scorecard:structuredClone(value.summary.scorecard)};
}
export function kpiPeriodDetail(cycle:KpiCycleState,ctx:KpiPeriodActorContext):KpiPeriodDetail {
 const summary=kpiCycleSummary(cycle),published=cycle.publications.find(row=>row.revision===cycle.publishedRevision);
 if(cycle.publishedRevision!==null&&!published)throw Error('Published KPI revision is unavailable.');
 return {...kpiPeriodCard(cycle,ctx,summary),rows:rows(cycle.manifest,summary),published:published?publication(published):null,
  pendingAmendment:cycle.amendments.some(row=>row.status==='PENDING')||cycle.publishedRevision!==null&&cycle.status!=='CLOSED',
  checkedAt:new Date().toISOString(),sourceState:'ready'};
}
export function kpiPeriodHistory(cycle:KpiCycleState):KpiPeriodHistory {
 return {cycleId:cycle.id,items:[...cycle.publications].sort((a,b)=>b.revision-a.revision).map(publication),
  checkedAt:new Date().toISOString(),sourceState:'ready'};
}
