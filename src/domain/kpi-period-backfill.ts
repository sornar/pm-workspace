import {actorScope} from './access.ts';
import {applyKpiPeriodCommand,kpiPeriodCapabilities,parseKpiPeriodCommand} from './kpi-period-engine.ts';
import {monthlyKpiPeriod} from './kpi-period-calculations.ts';
import {DomainError,fail,identifier,record} from './validation.ts';
import type {KpiCycleState,KpiMeasurementInput,KpiPeriodActorContext} from './kpi-period-model.ts';

/** Only a read-only decision aid. No certified value, receipt, correction or cycle is persisted here. */
export type KpiBackfillAction='CREATE_REQUIRED'|'SAVE_READY'|'RETURN_REQUIRED'|'AMENDMENT_READY'|'CONFLICT';
export interface KpiBackfillPreviewItem {
 sourceIndex:number;month:string;cycleId:string|null;version:number|null;publishedRevision:number|null;
 action:KpiBackfillAction;reason:string|null;
}
export interface KpiBackfillPreview {
 sourceState:'ready';checkedAt:string;items:KpiBackfillPreviewItem[];
 counts:Record<KpiBackfillAction,number>;
}
export interface KpiBackfillSource {month:string;measurement:KpiMeasurementInput}
export interface KpiBackfillRequest {
 teamId:string;periodSchemeId:string;startMonth:string;endMonth:string;sources:KpiBackfillSource[];
}
function strict(value:unknown,fields:readonly string[]):Record<string,unknown>{
 const data=record(value);
 if(Object.keys(data).some(field=>!fields.includes(field)))fail('VALIDATION','Unknown KPI backfill field.');
 return data;
}
function month(value:unknown):string {
 if(typeof value!=='string'||!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(value))fail('VALIDATION','Invalid KPI backfill month.');
 monthlyKpiPeriod(value);return value;
}
function offset(start:string,end:string):number {
 return (Number(end.slice(0,4))-Number(start.slice(0,4)))*12+Number(end.slice(5,7))-Number(start.slice(5,7));
}
/** Validates all provided certified sources; absent source input never implies zero or completion. */
export function parseKpiBackfillRequest(value:unknown):KpiBackfillRequest {
 const row=strict(value,['teamId','periodSchemeId','startMonth','endMonth','sources']);
 const teamId=identifier(row.teamId),periodSchemeId=identifier(row.periodSchemeId);
 const startMonth=month(row.startMonth),endMonth=month(row.endMonth),span=offset(startMonth,endMonth);
 if(span<0||span>11)fail('VALIDATION','Select at most twelve ordered KPI months.');
 if(!Array.isArray(row.sources)||row.sources.length<1||row.sources.length>100)fail('VALIDATION','Choose between one and 100 certified KPI inputs.');
 const seen=new Set<string>(),sourceKeys=new Set<string>();
 const sources:KpiBackfillSource[]=row.sources.map(input=>{
  const candidate=strict(input,['month','measurement']),sourceMonth=month(candidate.month);
  if(sourceMonth<startMonth||sourceMonth>endMonth)fail('VALIDATION','Source month outside explicit backfill range.');
  const source=record(candidate.measurement);
  const parsed=parseKpiPeriodCommand({...source,type:'SAVE_KPI_MEASUREMENT',version:1});
  if(parsed.type!=='SAVE_KPI_MEASUREMENT')fail('VALIDATION','Invalid certified measurement.');
  if(!parsed.attested)fail('VALIDATION','Certified source attestation is required.');
  const entry:KpiBackfillSource={month:sourceMonth,measurement:{kpiId:parsed.kpiId,observation:parsed.observation,
   evidence:parsed.evidence,attested:parsed.attested,reason:parsed.reason}};
  const identity=JSON.stringify([sourceMonth,parsed.kpiId,parsed.observation.inputKey]);
  const sourceIdentity=JSON.stringify([sourceMonth,parsed.observation.sourceKey]);
  if(seen.has(identity)||sourceKeys.has(sourceIdentity))fail('VALIDATION','Duplicated KPI backfill source identity.');
  seen.add(identity);sourceKeys.add(sourceIdentity);
  return entry;
 });
 return {teamId,periodSchemeId,startMonth,endMonth,sources};
}

/** The caller must load real scoped cycles from the authoritative store, not a fabricated aggregate fallback. */
export function previewKpiBackfill(cycles:readonly KpiCycleState[],ctx:KpiPeriodActorContext,input:unknown,now=new Date().toISOString()):KpiBackfillPreview{
 const request=parseKpiBackfillRequest(input),scope=actorScope(ctx.access,ctx.actor),mode=ctx.access?.cutover?.mode??'COMPATIBILITY';
 if(!ctx.actor.active||!ctx.activeMemberIds.includes(ctx.actor.id)||!ctx.activeTeamIds.includes(request.teamId)||
  !kpiPeriodCapabilities(scope,request.teamId,[],mode).read)fail('FORBIDDEN','KPI backfill Team is not accessible.',403);
 const indexed=new Map<string,KpiCycleState>();
 for(const cycle of cycles){
  // Do not expose another Team's period ID, status, count or source through preview.
  if(cycle.scope!==ctx.scope||cycle.teamId!==request.teamId||cycle.periodSchemeId!==request.periodSchemeId)continue;
  if(indexed.has(cycle.period.month))fail('STATE_DATA','Duplicate persisted KPI period identity.',503);
  indexed.set(cycle.period.month,cycle);
 }
 const counts:Record<KpiBackfillAction,number>={CREATE_REQUIRED:0,SAVE_READY:0,RETURN_REQUIRED:0,AMENDMENT_READY:0,CONFLICT:0};
 const items=request.sources.map(({month:sourceMonth,measurement},sourceIndex):KpiBackfillPreviewItem=>{
  const cycle=indexed.get(sourceMonth);
  let action:KpiBackfillAction='CREATE_REQUIRED',reason:string|null='An authorized manager must create an explicit KPI manifest before importing certified measurements.';
  if(cycle){
   if(cycle.status==='IN_REVIEW'){
    action='RETURN_REQUIRED';reason='An authorized reviewer must return this period to OPEN before a new certified input is saved.';
   }else{
    try{
     const command=cycle.status==='OPEN'
      ?{type:'SAVE_KPI_MEASUREMENT' as const,version:cycle.version,...measurement}
      :{type:'REQUEST_KPI_AMENDMENT' as const,version:cycle.version,reason:measurement.reason,changes:[measurement]};
     applyKpiPeriodCommand(cycle,ctx,command,now);
     action=cycle.status==='OPEN'?'SAVE_READY':'AMENDMENT_READY';reason=null;
    }catch(error){
     if(!(error instanceof DomainError))throw error;
     action='CONFLICT';reason='Certified input, current permissions or cycle revision requires review; refresh before confirming.';
    }
   }
  }
  counts[action]++;
  return {sourceIndex,month:sourceMonth,cycleId:cycle?.id??null,version:cycle?.version??null,
   publishedRevision:cycle?.publishedRevision??null,action,reason};
 });
 return {sourceState:'ready',checkedAt:now,items,counts};
}
