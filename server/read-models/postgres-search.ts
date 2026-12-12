import type {ActorScope,AccessState} from '../../src/domain/access.ts';
import type {State,CurrentRecord,Member,Project,Task} from '../../src/domain/model.ts';
import {emptyFteState} from '../../src/domain/fte-model.ts';
import {searchWorkspace} from '../../src/domain/search.ts';
import {fail} from '../../src/domain/validation.ts';
import type {KpiRow} from '../kpi-store.ts';
import type {SearchReadQuery,SearchReadRepository} from './types.ts';

export interface SearchQueryConnection {
 query(text:string,params?:unknown[]):Promise<{rows:Array<{projection?:unknown}>}>;
}

type Projection={
 mode:'COMPATIBILITY'|'ENFORCED';
 members:Member[];projects:Project[];tasks:Task[];
 workstreams:Record<string,unknown>[];governance:Record<string,unknown>[];
 registrations:Array<{id:string;status:string}>;planning:Array<{id:string;document:Record<string,unknown>}>;
 memberships:AccessState['teamMemberships'];projectTeams:AccessState['projectTeams'];
};

const SQL=`with cutover as (
 select coalesce((select mode from pm_workspace.pm_access_cutover where scope=$1),'COMPATIBILITY') as mode
)
select json_build_object(
 'mode',(select mode from cutover),
 'members',coalesce((select jsonb_agg(to_jsonb(m)-'scope'-'position' order by m.position)
   from pm_workspace.pm_members m cross join cutover c
   where m.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or m.id=$3 or (
    not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=m.scope and wr.member_id=m.id and wr.role='WORKSPACE_ADMIN')
    and exists(select 1 from pm_workspace.pm_team_memberships tm where tm.scope=m.scope and tm.member_id=m.id and tm.active and tm.team_id=any($2::text[]))
   ))),'[]'::jsonb),
 'projects',coalesce((select jsonb_agg(to_jsonb(p)-'scope'-'position' order by p.position)
   from pm_workspace.pm_projects p cross join cutover c
   where p.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or exists(
    select 1 from pm_workspace.pm_project_teams pt where pt.scope=p.scope and pt.project_id=p.id and pt.team_id=any($2::text[])
   ))),'[]'::jsonb),
 'tasks',coalesce((select json_agg((select task from (
     select t.id,t.title,t.description,t.workstream,t."projectId",t."ownerId",t.priority,t."dueDate",
       t.status,t."requiresReview",t.version,t."createdBy",t."createdAt",t."updatedAt",
       t."workType",t."estimatedHours",t."plannedStartDate"
   ) task) order by t.position)
   from pm_workspace.pm_tasks t join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream cross join cutover c
   where t.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or w."teamId"=any($2::text[]))),'[]'::json),
 'workstreams',coalesce((select jsonb_agg(to_jsonb(w)-'scope'-'position' order by w.position)
   from pm_workspace.pm_workstreams w cross join cutover c
   where w.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or w."teamId"=any($2::text[]))),'[]'::jsonb),
 'governance',coalesce((select jsonb_agg(to_jsonb(g)-'scope'-'position' order by g.position)
   from pm_workspace.pm_governance g cross join cutover c
   where g.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or exists(
    select 1 from pm_workspace.pm_project_teams pt where pt.scope=g.scope and pt.project_id=g."projectId" and pt.team_id=any($2::text[])
   ))),'[]'::jsonb),
 'registrations',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'status',r.status) order by r.position)
   from pm_workspace.pm_registrations r cross join cutover c
   where r.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or r.id=$3 or exists(
    select 1 from pm_workspace.pm_team_memberships tm where tm.scope=r.scope and tm.member_id=r.id and tm.active and tm.team_id=any($2::text[])
   ))),'[]'::jsonb),
 'planning',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'document',d.document) order by d.position)
   from pm_workspace.pm_planning_documents d cross join cutover c
   where d.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or d.document->>'teamId'=any($2::text[]))),'[]'::jsonb),
 'memberships',coalesce((select jsonb_agg(jsonb_build_object('id',tm.id,'memberId',tm.member_id,'teamId',tm.team_id,'role',tm.role,'active',tm.active,'version',tm.version,'createdAt',tm.created_at,'updatedAt',tm.updated_at,'source',tm.source) order by tm.id)
   from pm_workspace.pm_team_memberships tm cross join cutover c
   where tm.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or tm.member_id=$3 or tm.team_id=any($2::text[]))
    and (c.mode<>'ENFORCED' or $4::boolean or tm.member_id=$3 or not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=tm.scope and wr.member_id=tm.member_id and wr.role='WORKSPACE_ADMIN'))),'[]'::jsonb),
 'projectTeams',coalesce((select jsonb_agg(jsonb_build_object('id',pt.id,'projectId',pt.project_id,'teamId',pt.team_id,'version',pt.version,'createdAt',pt.created_at) order by pt.id)
   from pm_workspace.pm_project_teams pt cross join cutover c
   where pt.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or pt.team_id=any($2::text[]))),'[]'::jsonb)
) as projection`;

function stateFromProjection(projection:Projection):State{
 const current:CurrentRecord[]=[];
 for(const row of projection.workstreams){const id=String(row.id);current.push({id:'workstream:'+id,kind:'workstream',entityId:id,body:row});}
 for(const row of projection.governance){const id=String(row.id);current.push({id:'governance:'+id,kind:'governance',entityId:id,body:row});}
 for(const row of projection.registrations){current.push({id:'registration:'+row.id,kind:'registration',entityId:row.id,body:{status:row.status}});}
 for(const row of projection.planning){current.push({id:'planning:'+row.id,kind:'planning',entityId:row.id,body:{id:row.id,document:row.document}});}
 return {
  members:projection.members??[],projects:projection.projects??[],tasks:projection.tasks??[],links:[],updates:[],activity:[],current,fte:emptyFteState(),
  access:{workspaceRoles:[],teamMemberships:projection.memberships??[],projectTeams:projection.projectTeams??[],cutover:{mode:projection.mode,version:1,updatedAt:new Date(0).toISOString(),updatedBy:'system'}}
 };
}

export class PostgresSearchReadRepository implements SearchReadRepository {
 private db:SearchQueryConnection;private workspaceScope:string;private kpis:readonly KpiRow[];
 constructor(db:SearchQueryConnection,workspaceScope:string,kpis:readonly KpiRow[]=[]){this.db=db;this.workspaceScope=workspaceScope;this.kpis=kpis;}
 async search(scope:ActorScope,query:SearchReadQuery){
  const teams=[...scope.visibleTeamIds].sort(),admin=scope.workspaceRole==='WORKSPACE_ADMIN';
  const result=await this.db.query(SQL,[this.workspaceScope,teams,scope.memberId,admin]);
  const projection=result.rows[0]?.projection as Projection|undefined;if(!projection)fail('STATE_DATA','Operational search projection is unavailable.',503);
  const state=stateFromProjection(projection),actor=state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  const visibleKpis=projection.mode==='ENFORCED'&&!admin?this.kpis.filter(row=>scope.visibleTeamIds.has(row.team_id)):this.kpis;
  return {items:searchWorkspace(state,actor,query.q,query.limit,visibleKpis,scope)};
 }
}
