import type {State} from './model.ts';
import {getWorkstreams} from './workstreams.ts';
import {fail} from './validation.ts';

export interface AccessCutoverReport {
 unresolvedMembers:string[];
 unscopedProjects:string[];
 invalidProjectTasks:string[];
 lastAdminSafe:boolean;
}

export function projectTeamIds(state:Pick<State,'access'>,projectId:string):string[]{
 return [...new Set((state.access?.projectTeams??[]).filter(row=>row.projectId===projectId).map(row=>row.teamId))].sort();
}

const workstreamTeamId=(state:Pick<State,'activity'|'current'>,workstreamId:string):string=>
 getWorkstreams(state).find(row=>row.id===workstreamId)?.teamId??'';

export function validateProjectTaskTeam(state:State,projectId:string,workstreamId:string):void{
 if(!projectId||state.access?.cutover?.mode!=='ENFORCED')return;
 const teamId=workstreamTeamId(state,workstreamId);
 if(!teamId||!projectTeamIds(state,projectId).includes(teamId))
  fail('PROJECT_TEAM_SCOPE','Project work must use a Workstream whose Team is in the Project scope.',409);
}

export function accessCutoverPreflight(state:State):AccessCutoverReport{
 const access=state.access;
 const adminIds=new Set((access?.workspaceRoles??[]).filter(row=>row.role==='WORKSPACE_ADMIN').map(row=>row.memberId));
 const activeTeamMembers=new Set((access?.teamMemberships??[]).filter(row=>row.active).map(row=>row.memberId));
 const unresolvedMembers=state.members.filter(member=>member.active&&!adminIds.has(member.id)&&!activeTeamMembers.has(member.id)).map(member=>member.id).sort();
 const activeProjectIds=new Set(state.projects.filter(project=>!project.archived).map(project=>project.id));
 const unscopedProjects=state.projects.filter(project=>!project.archived&&projectTeamIds(state,project.id).length===0).map(project=>project.id).sort();
 const invalidProjectTasks=state.tasks.filter(task=>{
  if(!task.projectId||!activeProjectIds.has(task.projectId))return false;
  const teamId=workstreamTeamId(state,task.workstream);
  return !teamId||!projectTeamIds(state,task.projectId).includes(teamId);
 }).map(task=>task.id).sort();
 const lastAdminSafe=state.members.some(member=>member.active&&adminIds.has(member.id));
 return {unresolvedMembers,unscopedProjects,invalidProjectTasks,lastAdminSafe};
}
