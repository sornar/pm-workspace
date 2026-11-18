import type {AccessState,ActorScope,Capability,TeamRole,WorkspaceRole} from '../src/domain/access.ts';
import {accessStateFromTables} from './access-tables.ts';
import type {Member,SessionInfo,TeamDefinition,WorkstreamDefinition} from '../src/domain/model.ts';
import {fail} from '../src/domain/validation.ts';

export interface PublicActorScope {
 memberId:string;
 workspaceRole:WorkspaceRole;
 teamRoles:Array<{teamId:string;role:TeamRole}>;
 visibleTeamIds:string[];
 capabilities:Capability[];
}
export interface BootstrapReadState {actor:Member;access:AccessState;workstreams:WorkstreamDefinition[];}
export interface WorkspaceBootstrap {
 session:SessionInfo;
 teams:TeamDefinition[];
 workstreams:WorkstreamDefinition[];
 actorScope:PublicActorScope;
 features:Record<string,boolean>;
}
export interface BootstrapQueryConnection {query(text:string,params?:unknown[]):Promise<{rows:Record<string,any>[]}>;}

const iso=(value:unknown)=>value instanceof Date?value.toISOString():new Date(String(value)).toISOString();
export function publicBootstrapScope(scope:ActorScope):PublicActorScope{
 return {
  memberId:scope.memberId,
  workspaceRole:scope.workspaceRole,
  teamRoles:[...scope.teamRoles].sort(([a],[b])=>a.localeCompare(b)).map(([teamId,role])=>({teamId,role})),
  visibleTeamIds:[...scope.visibleTeamIds].sort(),
  capabilities:[...scope.capabilities].sort()
 };
}

export class PostgresBootstrapReadRepository {
 private db:BootstrapQueryConnection;private workspaceScope:string;
 constructor(db:BootstrapQueryConnection,workspaceScope:string){this.db=db;this.workspaceScope=workspaceScope;}
 async read(memberId:string):Promise<BootstrapReadState>{
  const args=[this.workspaceScope,memberId];
  const memberResult=await this.db.query('select id,name,email,"googleSub",role,active,version,"createdAt","defaultWeeklyCapacityHours" from pm_workspace.pm_members where scope=$1 and id=$2',args);
  const raw=memberResult.rows[0];if(!raw)fail('FORBIDDEN','บัญชีนี้ไม่มีสิทธิ์ใช้งานพื้นที่ทำงาน',403);
  const actor:Member={id:String(raw.id),name:String(raw.name),email:String(raw.email),googleSub:String(raw.googleSub),role:String(raw.role) as Member['role'],active:Boolean(raw.active),version:Number(raw.version),createdAt:iso(raw.createdAt),defaultWeeklyCapacityHours:raw.defaultWeeklyCapacityHours==null?null:Number(raw.defaultWeeklyCapacityHours)};
  const workstreams=await this.db.query('select id,"teamId",name,description,version,active,position from pm_workspace.pm_workstreams where scope=$1 order by position,id',[this.workspaceScope]);
  const workspaceRoles=await this.db.query('select id,member_id,role,version,created_at,updated_at from pm_workspace.pm_workspace_roles where scope=$1 and member_id=$2 order by id',args);
  const teamMemberships=await this.db.query('select id,member_id,team_id,role,active,version,created_at,updated_at,source from pm_workspace.pm_team_memberships where scope=$1 and member_id=$2 order by id',args);
  const cutover=await this.db.query('select mode,version,updated_at,updated_by from pm_workspace.pm_access_cutover where scope=$1',[this.workspaceScope]);
  const access=accessStateFromTables({pm_workspace_roles:workspaceRoles.rows,pm_team_memberships:teamMemberships.rows,pm_project_teams:[],pm_access_cutover:cutover.rows});
  const catalog=workstreams.rows.map(row=>({id:String(row.id),teamId:String(row.teamId),name:String(row.name),description:String(row.description??''),version:Number(row.version),...(row.active===null||row.active===undefined?{}:{active:Boolean(row.active)})}));
  return {actor,access,workstreams:catalog};
 }
}

export function buildWorkspaceBootstrap(input:{session:SessionInfo;teams:TeamDefinition[];workstreams:WorkstreamDefinition[];scope:ActorScope;enforced:boolean}):WorkspaceBootstrap{
 const admin=input.scope.workspaceRole==='WORKSPACE_ADMIN';
 const visible=(teamId:string)=>!input.enforced||admin||input.scope.visibleTeamIds.has(teamId);
 return {
  session:input.session,
  teams:input.teams.filter(team=>visible(team.id)),
  workstreams:input.workstreams.filter(workstream=>visible(workstream.teamId)),
  actorScope:publicBootstrapScope(input.scope),
  features:{scopedReads:true,workspaceBootstrap:true,workflowAutomation:true,crossTeamPortfolio:true}
 };
}
