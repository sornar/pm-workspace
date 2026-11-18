import type {Member,Project,State,Task} from './model.ts';
import {getWorkstreams} from './workstreams.ts';
import {projectTeamIds} from './project-scope.ts';
export {projectTeamIds} from './project-scope.ts';

export type WorkspaceRole='WORKSPACE_ADMIN'|'USER';
export type TeamRole='TEAM_PM'|'TEAM_MEMBER';
export type Capability=
 |'workspace.admin'|'team.manage'|'member.manage'|'project.manage'
 |'task.manage'|'task.review'|'fte.review'|'governance.decide'
 |'planning.manage'|'automation.manage'|'portfolio.read';

export interface WorkspaceRoleAssignment {
 id:string;
 memberId:string;
 role:WorkspaceRole;
 version:number;
 createdAt:string;
 updatedAt:string;
}

export interface TeamMembership {
 id:string;
 memberId:string;
 teamId:string;
 role:TeamRole;
 active:boolean;
 version:number;
 createdAt:string;
 updatedAt:string;
 source:'MANUAL'|'SCIM'|'GOOGLE_GROUP';
}

export interface ProjectTeamScope {
 id:string;
 projectId:string;
 teamId:string;
 version:number;
 createdAt:string;
}

export type AccessCutoverMode='COMPATIBILITY'|'ENFORCED';
export interface AccessCutover {
 mode:AccessCutoverMode;
 version:number;
 updatedAt:string;
 updatedBy:string;
}

export interface AccessState {
 workspaceRoles:WorkspaceRoleAssignment[];
 teamMemberships:TeamMembership[];
 projectTeams:ProjectTeamScope[];
 cutover?:AccessCutover;
}

export interface ActorScope {
 memberId:string;
 workspaceRole:WorkspaceRole;
 teamRoles:ReadonlyMap<string,TeamRole>;
 visibleTeamIds:ReadonlySet<string>;
 capabilities:ReadonlySet<Capability>;
}

export const CAPABILITIES:readonly Capability[]=[
 'workspace.admin','team.manage','member.manage','project.manage','task.manage','task.review',
 'fte.review','governance.decide','planning.manage','automation.manage','portfolio.read'
];

const TEAM_PM_CAPABILITIES:ReadonlySet<Capability>=new Set<Capability>([
 'team.manage','project.manage','task.manage','task.review','fte.review',
 'governance.decide','planning.manage','automation.manage','portfolio.read'
]);
const TEAM_MEMBER_CAPABILITIES:ReadonlySet<Capability>=new Set<Capability>(['portfolio.read']);

export const emptyAccessState=():AccessState=>({workspaceRoles:[],teamMemberships:[],projectTeams:[]});

export function actorScope(access:AccessState|undefined,member:Member):ActorScope {
 const explicitRole=access?.workspaceRoles.find(row=>row.memberId===member.id)?.role;
 const workspaceRole:WorkspaceRole=explicitRole??(access?.cutover?.mode==='ENFORCED'?'USER':member.role==='PM'?'WORKSPACE_ADMIN':'USER');
 const rows=(access?.teamMemberships??[])
  .filter(row=>row.memberId===member.id&&row.active)
  .sort((a,b)=>a.teamId.localeCompare(b.teamId)||a.id.localeCompare(b.id));
 const mutableRoles=new Map<string,TeamRole>();
 for(const row of rows){
  const current=mutableRoles.get(row.teamId);
  if(!current||row.role==='TEAM_PM')mutableRoles.set(row.teamId,row.role);
 }
 const teamRoles=new Map([...mutableRoles.entries()].sort(([a],[b])=>a.localeCompare(b)));
 const visibleTeamIds=new Set(teamRoles.keys());
 const capabilities=new Set<Capability>();
 if(workspaceRole==='WORKSPACE_ADMIN')for(const capability of CAPABILITIES)capabilities.add(capability);
 else for(const role of teamRoles.values())for(const capability of role==='TEAM_PM'?TEAM_PM_CAPABILITIES:TEAM_MEMBER_CAPABILITIES)capabilities.add(capability);
 return {memberId:member.id,workspaceRole,teamRoles,visibleTeamIds,capabilities};
}

export function can(scope:ActorScope,capability:Capability,teamId?:string):boolean {
 if(scope.workspaceRole==='WORKSPACE_ADMIN')return true;
 if(!scope.capabilities.has(capability))return false;
 if(capability==='portfolio.read'&&teamId===undefined)return scope.visibleTeamIds.size>0;
 if(teamId===undefined)return false;
 const role=scope.teamRoles.get(teamId);
 if(!role)return false;
 return (role==='TEAM_PM'?TEAM_PM_CAPABILITIES:TEAM_MEMBER_CAPABILITIES).has(capability);
}

export const accessEnforced=(state:Pick<State,'access'>):boolean=>state.access?.cutover?.mode==='ENFORCED';
export const workspaceAdmin=(scope:ActorScope):boolean=>scope.workspaceRole==='WORKSPACE_ADMIN';
export function taskTeamId(state:Pick<State,'activity'|'current'>,task:Pick<Task,'workstream'>):string{
 return getWorkstreams(state).find(row=>row.id===task.workstream)?.teamId??'';
}
export function canReadTask(state:Pick<State,'access'|'activity'|'current'>,scope:ActorScope,task:Pick<Task,'workstream'>):boolean{
 if(!accessEnforced(state))return true;
 const teamId=taskTeamId(state,task);
 return workspaceAdmin(scope)||Boolean(teamId&&scope.visibleTeamIds.has(teamId));
}
/** Reject unresolved current Team data for new writes; legacy reconstruction remains unchanged. */
export function canWriteVisibleTask(state:Pick<State,'access'|'activity'|'current'>,scope:ActorScope,task:Pick<Task,'workstream'>):boolean{
 if(!accessEnforced(state)||workspaceAdmin(scope))return true;
 if(state.current){
  const row=state.current.find(item=>item.kind==='workstream'&&item.entityId===task.workstream);
  if(!row||row.body.id!==task.workstream||typeof row.body.teamId!=='string'||!row.body.teamId.trim())return false;
 }
 return canReadTask(state,scope,task);
}
export function canManageTask(state:Pick<State,'access'|'activity'|'current'>,scope:ActorScope,task:Pick<Task,'workstream'>,capability:Extract<Capability,'task.manage'|'task.review'|'fte.review'>='task.manage'):boolean{
 if(!accessEnforced(state))return workspaceAdmin(scope);
 const teamId=taskTeamId(state,task);
 return Boolean(teamId&&can(scope,capability,teamId));
}
export function canReadMember(state:Pick<State,'access'>,scope:ActorScope,memberId:string):boolean{
 if(!accessEnforced(state)||workspaceAdmin(scope)||scope.memberId===memberId)return true;
 if((state.access?.workspaceRoles??[]).some(row=>row.memberId===memberId&&row.role==='WORKSPACE_ADMIN'))return false;
 return (state.access?.teamMemberships??[]).some(row=>row.active&&row.memberId===memberId&&scope.visibleTeamIds.has(row.teamId));
}
export function canReadProject(state:Pick<State,'access'>,scope:ActorScope,project:Pick<Project,'id'>|string):boolean{
 if(!accessEnforced(state))return true;
 if(workspaceAdmin(scope))return true;
 return projectTeamIds(state,typeof project==='string'?project:project.id).some(teamId=>scope.visibleTeamIds.has(teamId));
}
export function canManageProject(state:Pick<State,'access'>,scope:ActorScope,project:Pick<Project,'id'>|string):boolean{
 if(!accessEnforced(state))return workspaceAdmin(scope);
 if(workspaceAdmin(scope))return true;
 const teams=projectTeamIds(state,typeof project==='string'?project:project.id);
 return teams.length===1&&can(scope,'project.manage',teams[0]);
}
