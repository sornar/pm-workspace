import type {TeamDefinition} from '../src/domain/model.ts';

/** Exact fields read from the authoritative KPI and Team masters. Never accept a browser-supplied catalog. */
export interface AnnualCostSavingMasterRow {
 id:number;
 name:string;
 unit:string;
 team:string;
 team_id:string;
 start_date:string;
 end_date:string;
}

export type AnnualCostSavingMasterResolution=
 | {status:'RESOLVED';kpiId:number;teamId:string}
 | {status:'BLOCKED';reason:string};

/** Q04: identify the 2026 THB pilot from current Master without inventing IDs or replacing a USD KPI.
 * This read-only binding does not verify Portfolio weights, Goal evidence or annual Actual approvals.
 */
export function resolveAnnualCostSavingMaster(
 rows:readonly AnnualCostSavingMasterRow[],
 teams:readonly TeamDefinition[],
):AnnualCostSavingMasterResolution {
 const blocked=(reason:string):AnnualCostSavingMasterResolution=>({status:'BLOCKED',reason});
 if(!Array.isArray(rows)||!Array.isArray(teams)||!teams.length)
  return blocked('Authoritative KPI and Team masters are required.');
 const teamIds=teams.map(team=>team?.id);
 if(teamIds.some(id=>typeof id!=='string'||!id.trim())||new Set(teamIds).size!==teamIds.length)
  return blocked('Team master identity is invalid or ambiguous.');
 const matches=rows.filter(row=>row?.name==='Cost Saving'
  &&row.unit==='THB'&&row.start_date==='2026-01-01'&&row.end_date==='2026-12-31');
 if(matches.length!==1)return blocked('A unique exact 2026 THB Cost Saving KPI is required.');
 const [candidate]=matches;
 if(!Number.isSafeInteger(candidate.id)||candidate.id<1)
  return blocked('Exact KPI ID is invalid.');
 if(!teams.some(team=>team.id===candidate.team_id&&team.active&&team.name===candidate.team))
  return blocked('KPI Team must match one active authoritative Team by ID and name.');
 return {status:'RESOLVED',kpiId:candidate.id,teamId:candidate.team_id};
}
