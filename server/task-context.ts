import type {ActorScope,AccessCutoverMode} from '../src/domain/access.ts';
import type {Project,PublicMember,WorkspaceAccessView} from '../src/domain/model.ts';

export interface TaskContext {members:PublicMember[];projects:Project[];access?:WorkspaceAccessView;}
export interface TaskContextConnection {query(text:string,params?:unknown[]):Promise<{rows:Record<string,any>[]}>;}

const iso=(value:unknown)=>value instanceof Date?value.toISOString():new Date(String(value)).toISOString();
const date=(value:unknown)=>value==null?'':value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10);

export class PostgresTaskContextReadRepository {
 private db:TaskContextConnection;private workspaceScope:string;
 constructor(db:TaskContextConnection,workspaceScope:string){this.db=db;this.workspaceScope=workspaceScope;}
 async read(scope:ActorScope,mode:AccessCutoverMode,version:number):Promise<TaskContext>{
  const admin=scope.workspaceRole==='WORKSPACE_ADMIN',visibleTeams=[...scope.visibleTeamIds].sort(),manageableTeams=[...scope.teamRoles].filter(([,role])=>role==='TEAM_PM').map(([teamId])=>teamId).sort();
  const memberRows=await this.db.query(`select m.id,m.name,m.email,m.role,m.active,m.version,m."createdAt",m."defaultWeeklyCapacityHours"
    from pm_workspace.pm_members m
    where m.scope=$1
     and not exists(select 1 from pm_workspace.pm_registrations r where r.scope=m.scope and r.id=m.id and r.status in ('pending','rejected'))
     and ($2::text<>'ENFORCED' or $3::boolean or m.id=$4 or (
      not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=m.scope and wr.member_id=m.id and wr.role='WORKSPACE_ADMIN')
      and exists(select 1 from pm_workspace.pm_team_memberships tm where tm.scope=m.scope and tm.member_id=m.id and tm.active and tm.team_id=any($5::text[]))
     )) order by m.position,m.id`,[this.workspaceScope,mode,admin,scope.memberId,visibleTeams]);
  const projectRows=await this.db.query(`select p.id,p.title,p.description,p."ownerId",p."startDate"::text as "startDate",p."dueDate"::text as "dueDate",p.archived,p.version,p."createdAt",p."updatedAt"
    from pm_workspace.pm_projects p
    where p.scope=$1 and ($2::text<>'ENFORCED' or $3::boolean or exists(
     select 1 from pm_workspace.pm_project_teams pt where pt.scope=p.scope and pt.project_id=p.id and pt.team_id=any($4::text[])
    )) order by p.position,p.id`,[this.workspaceScope,mode,admin,visibleTeams]);
  const membershipRows=await this.db.query(`select tm.id,tm.member_id,tm.team_id,tm.role,tm.active,tm.version,tm.source from pm_workspace.pm_team_memberships tm
    where tm.scope=$1 and ($2::text<>'ENFORCED' or $3::boolean or tm.team_id=any($4::text[]))
     and ($2::text<>'ENFORCED' or $3::boolean or not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=tm.scope and wr.member_id=tm.member_id and wr.role='WORKSPACE_ADMIN')) order by tm.id`,[this.workspaceScope,mode,admin,manageableTeams]);
  const projectIds=projectRows.rows.map(row=>String(row.id));
  const projectTeams=projectIds.length?(await this.db.query('select id,project_id,team_id,version from pm_workspace.pm_project_teams where scope=$1 and project_id=any($2::text[]) order by id',[this.workspaceScope,projectIds])).rows:[];
  const members:PublicMember[]=memberRows.rows.map(row=>({id:String(row.id),name:String(row.name),email:String(row.email),role:String(row.role) as PublicMember['role'],active:Boolean(row.active),version:Number(row.version),createdAt:iso(row.createdAt),defaultWeeklyCapacityHours:row.defaultWeeklyCapacityHours==null?null:Number(row.defaultWeeklyCapacityHours)}));
  const projects:Project[]=projectRows.rows.map(row=>({id:String(row.id),title:String(row.title),description:String(row.description??''),ownerId:String(row.ownerId),startDate:date(row.startDate),dueDate:date(row.dueDate),archived:Boolean(row.archived),version:Number(row.version),createdAt:iso(row.createdAt),updatedAt:iso(row.updatedAt)}));
  const access:WorkspaceAccessView={mode,version,workspaceAdmin:admin,manageableTeamIds:manageableTeams,
   memberships:membershipRows.rows.map(row=>({id:String(row.id),memberId:String(row.member_id),teamId:String(row.team_id),role:String(row.role) as 'TEAM_PM'|'TEAM_MEMBER',active:Boolean(row.active),version:Number(row.version),source:String(row.source) as 'MANUAL'|'SCIM'|'GOOGLE_GROUP'})),
   projectTeams:projectTeams.map(row=>({id:String(row.id),projectId:String(row.project_id),teamId:String(row.team_id),version:Number(row.version) }))};
  return {members,projects,access};
 }
}
