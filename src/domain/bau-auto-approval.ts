import {nextBauNominalMondayAfterApproval,planWeeklyBauDates,bauTimestampMilliseconds,type WeeklyBauDates} from './bau-weekly-policy.ts';
import type {CalendarData} from './work-calendar.ts';

export interface ApprovedBauConfigEvidence {
 scheduleId:string;
 configVersion:number;
 pmMemberId:string;
 receiptId:string;
 approvedAt:string;
}
export interface BauAutoConfigSnapshot {
 id:string;
 version:number;
 status:string;
 calendarVersion:number;
 teamId:string;
 workstreamId:string;
 ownerMemberId:string;
 approval:ApprovedBauConfigEvidence|null;
}
/** Inputs must be sourced from the server's current access/membership records, never a browser command. */
export interface TrustedBauAutoCatalog {
 activeMemberIds:readonly string[];
 activeTeamIds:readonly string[];
 activeWorkstreams:readonly {id:string;teamId:string}[];
 authorizedPmIds:readonly string[];
 /** Active, verified Team memberships, not a workspace-wide PM flag. */
 activeTeamMemberships:readonly {memberId:string;teamId:string;role:'TEAM_PM'|'TEAM_MEMBER';active:boolean}[];
 workspaceAdminMemberIds:readonly string[];
}
export interface BauAutoDryRun {
 status:'BLOCKED'|'NOT_DUE'|'MISSED_MANUAL_REVIEW'|'ALREADY_CREATED'|'PREVIEW_ELIGIBLE';
 occurrenceKey:string;
 plan?:WeeklyBauDates;
 reason?:string;
}


/** B09: read-only prerequisite gate. Does not approve config, schedule work or create a Task. */
export function previewApprovedBauAutoCreate(
 config:BauAutoConfigSnapshot,
 catalog:TrustedBauAutoCatalog,
 calendar:CalendarData,
 nominalMonday:string,
 now:string,
 alreadyCreatedKeys:readonly (string|null|undefined)[],
):BauAutoDryRun {
 const current=bauTimestampMilliseconds(now);
 const occurrenceKey=JSON.stringify([config.id,nominalMonday]);
 const blocked=(reason:string):BauAutoDryRun=>({status:'BLOCKED',occurrenceKey,reason});
 if(config.status!=='ACTIVE'||!config.approval)
  return blocked('An explicitly approved active BAU config is required.');
 const approval=config.approval;
 if(!Number.isSafeInteger(config.version)||config.version<1
  ||approval.scheduleId!==config.id||approval.configVersion!==config.version
  ||!approval.receiptId.trim()||!approval.pmMemberId.trim()
  ||!catalog.authorizedPmIds.includes(approval.pmMemberId)
  ||bauTimestampMilliseconds(approval.approvedAt)>current)
  return blocked('A current authorized PM approval receipt is required.');
 if(!calendar||config.calendarVersion!==calendar.version)
  return blocked('Revalidate the schedule against the approved Work Calendar version.');
 const admin=(memberId:string)=>catalog.workspaceAdminMemberIds?.includes(memberId)===true;
 const ownerInTeam=admin(config.ownerMemberId)||catalog.activeTeamMemberships?.some(row=>
  row.active===true&&row.memberId===config.ownerMemberId&&row.teamId===config.teamId);
 const approvingPmInTeam=admin(approval.pmMemberId)||catalog.activeTeamMemberships?.some(row=>
  row.active===true&&row.memberId===approval.pmMemberId&&row.teamId===config.teamId&&row.role==='TEAM_PM');
 if(!config.id||!config.teamId||!config.ownerMemberId||!config.workstreamId
  ||!catalog.activeTeamIds.includes(config.teamId)
  ||!catalog.activeMemberIds.includes(config.ownerMemberId)
  ||!catalog.activeMemberIds.includes(approval.pmMemberId)
  ||!ownerInTeam||!approvingPmInTeam
  ||!catalog.activeWorkstreams.some(row=>row.id===config.workstreamId&&row.teamId===config.teamId))
  return blocked('Active owner, PM, Team and Workstream mapping must be verified.');
 const plan=planWeeklyBauDates(nominalMonday,calendar);
 if(plan.nominalDate<nextBauNominalMondayAfterApproval(approval.approvedAt))
  return blocked('First automatic cycle must be the next Monday after Config approval.');
 if(alreadyCreatedKeys.includes(occurrenceKey))return {status:'ALREADY_CREATED',occurrenceKey,plan};
 const start=bauTimestampMilliseconds(plan.startLocalAt);
 if(current<start)return {status:'NOT_DUE',occurrenceKey,plan};
 // Q11: no automatic catch-up. The app-owned runner may create only during the scheduled 09:00 minute.
 if(current>=start+60_000)return {status:'MISSED_MANUAL_REVIEW',occurrenceKey,plan};
 return {status:'PREVIEW_ELIGIBLE',occurrenceKey,plan};
}
