import {actorScope} from '../src/domain/access.ts';
import type {State,TeamDefinition} from '../src/domain/model.ts';
import {
 createAnnualCostSavingDraft,submitAnnualActual,reviewAnnualActual,
 type AnnualActualRevision,type AnnualCostSavingDefinition,type AnnualCostSavingDraft,
} from '../src/domain/kpi-annual-goal.ts';
import type {KpiDecimal} from '../src/domain/kpi-period-model.ts';

/** Server-only preflight for the local Annual KPI domain.
 * A trusted server must load fresh scoped State, Team catalog and verified subject
 * inside its future transaction. This adapter neither loads data nor writes storage.
 */
function requireAnnualActor(
 state:Readonly<State>,teams:readonly TeamDefinition[],
 definition:AnnualCostSavingDefinition,actorId:string,action:'GOAL'|'ACTUAL'|'REVIEW',
):void {
 if(state.access?.cutover?.mode!=='ENFORCED')
  throw new RangeError('ENFORCED Access scope is required for Annual Goal Setting.');
 if(!Array.isArray(teams)||!teams.length)throw new RangeError('Authoritative Team catalog is required.');
 const ids=teams.map(row=>row.id);
 if(ids.some(id=>!id)||new Set(ids).size!==ids.length)
  throw new RangeError('Invalid Team catalog mapping.');
 if(!teams.some(row=>row.id===definition.teamId&&row.active))
  throw new RangeError('Annual KPI Team mapping must be active.');
 if(!definition.portfolioId||!Number.isSafeInteger(definition.kpiId)||definition.kpiId<1)
  throw new RangeError('Annual KPI and Portfolio mapping required.');
 if(definition.pmId===definition.dataOwnerId)
  throw new RangeError('Independent PM reviewer and Data Owner identities required.');
 const pm=state.members.find(row=>row.id===definition.pmId&&row.active);
 const owner=state.members.find(row=>row.id===definition.dataOwnerId&&row.active);
 if(!pm)throw new RangeError('Active assigned PM member required.');
 if(!owner)throw new RangeError('Active Data Owner member required.');
 const pmScope=actorScope(state.access,pm),ownerScope=actorScope(state.access,owner);
 if(pmScope.workspaceRole!=='WORKSPACE_ADMIN'&&pmScope.teamRoles.get(definition.teamId)!=='TEAM_PM')
  throw new RangeError('PM lacks current assigned Team scope.');
 if(ownerScope.workspaceRole!=='WORKSPACE_ADMIN'&&!ownerScope.visibleTeamIds.has(definition.teamId))
  throw new RangeError('Data Owner lacks current Team scope.');
 const expected=action==='ACTUAL'?definition.dataOwnerId:definition.pmId;
 if(actorId!==expected)throw new RangeError(action==='ACTUAL'
  ?'FORBIDDEN: only assigned Data Owner may enter annual Actual.'
  :'FORBIDDEN: only assigned PM may manage or approve this annual Goal.');
}
export function createTrustedAnnualGoal(
 state:Readonly<State>,teams:readonly TeamDefinition[],
 definition:AnnualCostSavingDefinition,actorId:string,
):AnnualCostSavingDraft {
 requireAnnualActor(state,teams,definition,actorId,'GOAL');
 return createAnnualCostSavingDraft(definition,actorId);
}
export function submitTrustedAnnualActual(
 state:Readonly<State>,teams:readonly TeamDefinition[],
 draft:AnnualCostSavingDraft,actorId:string,
 input:{actual:KpiDecimal;evidenceRef:string;recordedAt:string;reason?:string},
 expectedVersion:number,
):AnnualCostSavingDraft {
 requireAnnualActor(state,teams,draft.definition,actorId,'ACTUAL');
 return submitAnnualActual(draft,actorId,input,expectedVersion);
}
export function reviewTrustedAnnualActual(
 state:Readonly<State>,teams:readonly TeamDefinition[],
 draft:AnnualCostSavingDraft,actorId:string,revision:AnnualActualRevision['revision'],
 approved:boolean,reviewedAt:string,expectedVersion:number,decisionReason='',
):AnnualCostSavingDraft {
 requireAnnualActor(state,teams,draft.definition,actorId,'REVIEW');
 return reviewAnnualActual(draft,actorId,revision,approved,reviewedAt,expectedVersion,decisionReason);
}
