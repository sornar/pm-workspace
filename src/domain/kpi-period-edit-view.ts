import {actorScope} from './access.ts';
import {applyKpiPeriodCommand,kpiPeriodCapabilities,latestMeasurements} from './kpi-period-engine.ts';
import {DomainError,fail} from './validation.ts';
import type {KpiCycleDefinition,KpiCycleState,KpiInputSlot,KpiMeasurementRevision,KpiPeriodActorContext,KpiPeriodCommand,KpiAmendment} from './kpi-period-model.ts';

export interface KpiActionAvailability {allowed:boolean;reason:string|null;code?:string;}
export type KpiEditorMeasurement=Omit<KpiMeasurementRevision,'recordedBy'>;
export interface KpiEditorSlot extends KpiInputSlot {
 measurement:KpiEditorMeasurement|null;canSave:boolean;saveReason:string|null;review:KpiActionAvailability;
}
export interface KpiEditorRow extends Omit<KpiCycleDefinition,'editorIds'|'slots'> {
 slots:KpiEditorSlot[];exclude:KpiActionAvailability;
}
export interface KpiEditorAmendment extends Pick<KpiAmendment,'id'|'originalPublishedRevision'|'changes'|'terms'|'reason'|'status'|'requestedAt'|'decidedAt'|'decisionReason'> {
 accept:KpiActionAvailability;reject:KpiActionAvailability;
}
export interface KpiPeriodEditorContext {
 cycleId:string;teamId:string;period:KpiCycleState['period'];version:number;status:KpiCycleState['status'];
 workingRevision:number;publishedRevision:number|null;rows:KpiEditorRow[];amendments:KpiEditorAmendment[];
 actions:{submit:KpiActionAvailability;return:KpiActionAvailability;close:KpiActionAvailability};
 checkedAt:string;sourceState:'ready';
}
export interface KpiPeriodCatalogQuery {teamId:string;limit?:number;offset?:number;}
export interface KpiCatalogSource {id:number;teamId:string;title:string;unit:string;definitionVersion:number;target:string|number;}
export interface KpiPeriodCatalogPage {
 items:KpiCatalogSource[];total:number;limit:number;offset:number;members:{id:string;name:string}[];
 checkedAt:string;sourceState:'ready';
}
/** Read-only preflight: the actual transition supplies both authorization and state reasons. */
function availability(cycle:KpiCycleState,ctx:KpiPeriodActorContext,command:KpiPeriodCommand,now:string):KpiActionAvailability {
 try{applyKpiPeriodCommand(cycle,ctx,command,now);return {allowed:true,reason:null};}
 catch(error){if(!(error instanceof DomainError))throw error;return {allowed:false,reason:error.message,code:error.code};}
}
const unavailable=(reason:string):KpiActionAvailability=>({allowed:false,reason});
function measurement(row:KpiMeasurementRevision):KpiEditorMeasurement {
 const {recordedBy,...safe}=row;void recordedBy;return structuredClone(safe);
}
/** Private editor DTO; never use the public summary as a substitute for these inputs. */
export function kpiPeriodEditor(cycle:KpiCycleState,ctx:KpiPeriodActorContext,now=new Date().toISOString()):KpiPeriodEditorContext {
 const scope=actorScope(ctx.access,ctx.actor),mode=ctx.access?.cutover?.mode??'COMPATIBILITY';
 const rights=kpiPeriodCapabilities(scope,cycle.teamId,cycle.manifest.flatMap(row=>row.editorIds),mode);
 if(cycle.scope!==ctx.scope||!ctx.activeTeamIds.includes(cycle.teamId)||!rights.edit)fail('FORBIDDEN','No current assigned KPI editor authority.',403);
 const definitions=cycle.manifest.filter(row=>rights.manage||row.editorIds.includes(ctx.actor.id));
 const permitted=new Set(definitions.map(row=>row.kpiId));
 const latest=latestMeasurements(cycle),version=cycle.version;
 const preflight=(command:KpiPeriodCommand)=>availability(cycle,ctx,command,now);
 const rows=definitions.map((definition):KpiEditorRow=>{
  const {editorIds,slots,...safe}=definition;void editorIds;
  return {...structuredClone(safe),slots:slots.map(slot=>{
   const current=latest.find(row=>row.kpiId===definition.kpiId&&row.observation.inputKey===slot.inputKey);
   return {...structuredClone(slot),measurement:current?measurement(current):null,
    canSave:cycle.status==='OPEN',saveReason:cycle.status==='OPEN'?null:'Return the cycle to OPEN before saving a measurement.',
    review:current?preflight({type:'REVIEW_KPI_MEASUREMENT',version,kpiId:definition.kpiId,inputKey:slot.inputKey,measurementRevision:current.revision}):unavailable('No measurement to review.')};
  }),exclude:preflight({type:'EXCLUDE_KPI_NO_ACTIVITY',version,kpiId:definition.kpiId,reason:'Availability check only'})};
 });
 const amendments=cycle.amendments.filter(row=>rights.manage||(row.requestedBy===ctx.actor.id&&!row.terms&&row.changes.every(change=>permitted.has(change.kpiId))))
  .map((row):KpiEditorAmendment=>({id:row.id,originalPublishedRevision:row.originalPublishedRevision,changes:structuredClone(row.changes),
   ...(row.terms?{terms:structuredClone(row.terms)}:{}),reason:row.reason,status:row.status,requestedAt:row.requestedAt,
   decidedAt:row.decidedAt,decisionReason:row.decisionReason,
   accept:preflight({type:'DECIDE_KPI_AMENDMENT',version,amendmentId:row.id,approved:true,reason:'Availability check only'}),
   reject:preflight({type:'DECIDE_KPI_AMENDMENT',version,amendmentId:row.id,approved:false,reason:'Availability check only'})}));
 return {cycleId:cycle.id,teamId:cycle.teamId,period:structuredClone(cycle.period),version,status:cycle.status,
  workingRevision:cycle.workingRevision,publishedRevision:cycle.publishedRevision,rows,amendments,
  actions:{submit:preflight({type:'SUBMIT_KPI_CYCLE',version}),return:preflight({type:'RETURN_KPI_CYCLE',version,reason:'Availability check only'}),
   close:preflight({type:'CLOSE_KPI_CYCLE',version})},checkedAt:now,sourceState:'ready'};
}
