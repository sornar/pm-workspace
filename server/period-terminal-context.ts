import {actorScope} from '../src/domain/access.ts';
import {kpiPeriodCapabilities,latestMeasurements} from '../src/domain/kpi-period-engine.ts';
import type {KpiCycleState,KpiPeriodActorContext,KpiPeriodCommand} from '../src/domain/kpi-period-model.ts';
import {terminalAuthorized,type Command} from './period-terminal-authorization.ts';

/** Conservative recovery precondition; the transaction must also check the session subject. */
export function canAuthorizePeriodTerminal(ctx:KpiPeriodActorContext,cycle:KpiCycleState|null,command:KpiPeriodCommand):boolean {
 try{
  const teamId=command.type==='CREATE_KPI_CYCLE'?command.teamId:cycle?.teamId;
  if(!teamId||!ctx.scope||!ctx.actor.active||!ctx.activeMemberIds.includes(ctx.actor.id)||
    !ctx.activeTeamIds.includes(teamId)||(cycle&&(cycle.scope!==ctx.scope||cycle.teamId!==teamId)))return false;
  const scope=actorScope(ctx.access,ctx.actor),mode=ctx.access?.cutover?.mode??'COMPATIBILITY';
  const rights=kpiPeriodCapabilities(scope,teamId,[],mode);
  const currentKpiIds=cycle?cycle.manifest.map(row=>row.kpiId):null;
  const editableKpiIds=cycle?cycle.manifest.filter(row=>kpiPeriodCapabilities(scope,teamId,row.editorIds,mode).edit).map(row=>row.kpiId):[];
  const latest=cycle?latestMeasurements(cycle).map(row=>({kpiId:row.kpiId,inputKey:row.observation.inputKey,recordedBy:row.recordedBy})):null;
  let action:Command;
  switch(command.type){
   case 'CREATE_KPI_CYCLE':action={kind:'CREATE'};break;
   case 'SAVE_KPI_MEASUREMENT':action={kind:'SAVE',kpiId:command.kpiId};break;
   case 'SUBMIT_KPI_CYCLE':action={kind:'SUBMIT'};break;
   case 'REVIEW_KPI_MEASUREMENT':action={kind:'REVIEW',kpiId:command.kpiId,inputKey:command.inputKey};break;
   case 'RETURN_KPI_CYCLE':action={kind:'RETURN'};break;
   case 'EXCLUDE_KPI_NO_ACTIVITY':action={kind:'EXCLUDE',kpiId:command.kpiId};break;
   case 'CLOSE_KPI_CYCLE':action={kind:'CLOSE'};break;
   case 'REQUEST_KPI_AMENDMENT':action={kind:'REQUEST_AMENDMENT',kpiIds:[...new Set(command.changes.map(row=>row.kpiId))],hasTerms:Boolean(command.terms)};break;
   case 'DECIDE_KPI_AMENDMENT':action={kind:'DECIDE_AMENDMENT',amendmentId:command.amendmentId};break;
   default:return false;
  }
  return terminalAuthorized(action,{actorId:ctx.actor.id,activeTeam:true,read:rights.read,manage:rights.manage,
   currentKpiIds,editableKpiIds,submissionActorId:cycle?.submission?.actorId??null,latestMeasurements:latest,
   amendments:cycle?cycle.amendments.map(row=>({id:row.id,requestedBy:row.requestedBy})):null});
 }catch{return false;}
}
