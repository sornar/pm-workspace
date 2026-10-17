import {parseKpiPeriodCommand} from './kpi-period-engine.ts';
import type {KpiPeriodEnvelope} from './kpi-period-view.ts';
import {fail,identifier,record} from './validation.ts';

/** Shared strict boundary for HTTP commands and browser recovery; never accepts authority. */
export function parseKpiPeriodEnvelope(input:unknown):KpiPeriodEnvelope {
 const raw=record(input);
 if(Object.keys(raw).some(key=>!['requestId','cycleId','command'].includes(key)))fail('VALIDATION','Unknown KPI envelope field.');
 const requestId=identifier(raw.requestId);
 if(requestId.length<8||requestId.length>120)fail('VALIDATION','Stable request ID required.');
 const command=parseKpiPeriodCommand(raw.command);
 if(command.type==='CREATE_KPI_CYCLE'){
  if(raw.cycleId!==undefined&&raw.cycleId!==command.id)fail('VALIDATION','Mismatched cycle ID.');
  return {requestId,...(raw.cycleId!==undefined?{cycleId:command.id}:{}),command};
 }
 return {requestId,cycleId:identifier(raw.cycleId),command};
}
export function kpiPeriodCycleId(envelope:KpiPeriodEnvelope):string {
 return envelope.command.type==='CREATE_KPI_CYCLE'?envelope.command.id:identifier(envelope.cycleId);
}
