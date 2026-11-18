import type {ActorScope,AccessState} from '../../src/domain/access.ts';
import type {CurrentRecord,Member,Project,State,Task} from '../../src/domain/model.ts';
import type {OutcomeLink} from '../../src/domain/outcomes.ts';
import {emptyFteState} from '../../src/domain/fte-model.ts';
import {outcomePortfolio,type OutcomePortfolioQuery} from '../../src/domain/outcome-view.ts';
import {fail} from '../../src/domain/validation.ts';
import type {KpiRow} from '../kpi-store.ts';
import type {OutcomeReadRepository} from './types.ts';

export interface OutcomeQueryConnection {
 query(text:string,params?:unknown[]):Promise<{rows:Array<{projection?:unknown}>}>;
}

type Projection={
 mode:'COMPATIBILITY'|'ENFORCED';
 members:Member[];projects:Project[];tasks:Task[];
 workstreams:Record<string,unknown>[];outcomeLinks:OutcomeLink[];
 projectTeams:AccessState['projectTeams'];
};

const SQL=`with cutover as (
 select coalesce((select mode from pm_workspace.pm_access_cutover where scope=$1),'COMPATIBILITY') as mode
)
select jsonb_build_object(
 'mode',(select mode from cutover),
 'members',coalesce((select jsonb_agg(to_jsonb(m)-'scope'-'position' order by m.position)
   from pm_workspace.pm_members m where m.scope=$1 and m.id=$3),'[]'::jsonb),
 'projects',coalesce((select jsonb_agg(to_jsonb(p)-'scope'-'position' order by p.position)
   from pm_workspace.pm_projects p cross join cutover c
   where p.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or exists(
    select 1 from pm_workspace.pm_project_teams pt where pt.scope=p.scope and pt.project_id=p.id and pt.team_id=any($2::text[])
   ))),'[]'::jsonb),
 'tasks',coalesce((select jsonb_agg(to_jsonb(t)-'scope'-'position' order by t.position)
   from pm_workspace.pm_tasks t join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream cross join cutover c
   where t.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or w."teamId"=any($2::text[]))),'[]'::jsonb),
 'workstreams',coalesce((select jsonb_agg(to_jsonb(w)-'scope'-'position' order by w.position)
   from pm_workspace.pm_workstreams w cross join cutover c
   where w.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or w."teamId"=any($2::text[]))),'[]'::jsonb),
 'outcomeLinks',coalesce((select jsonb_agg(to_jsonb(l)-'scope'-'position' order by l.position)
   from pm_workspace.pm_outcome_links l cross join cutover c
   where l.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean
    or (l."targetKind"='task' and exists(
      select 1 from pm_workspace.pm_tasks t join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream
      where t.scope=l.scope and t.id=l."targetId" and w."teamId"=any($2::text[])
    ))
    or (l."targetKind"='project' and exists(
      select 1 from pm_workspace.pm_project_teams pt where pt.scope=l.scope and pt.project_id=l."targetId" and pt.team_id=any($2::text[])
    ))
   )),'[]'::jsonb),
 'projectTeams',coalesce((select jsonb_agg(jsonb_build_object('id',pt.id,'projectId',pt.project_id,'teamId',pt.team_id,'version',pt.version,'createdAt',pt.created_at) order by pt.id)
   from pm_workspace.pm_project_teams pt cross join cutover c
   where pt.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or pt.team_id=any($2::text[]))),'[]'::jsonb)
) as projection`;

function stateFromProjection(projection:Projection):State{
 const current:CurrentRecord[]=[];
 for(const row of projection.workstreams??[]){const id=String(row.id);current.push({id:'workstream:'+id,kind:'workstream',entityId:id,body:row});}
 return {
  members:projection.members??[],projects:projection.projects??[],tasks:projection.tasks??[],links:[],updates:[],activity:[],current,fte:emptyFteState(),outcomeLinks:projection.outcomeLinks??[],
  access:{workspaceRoles:[],teamMemberships:[],projectTeams:projection.projectTeams??[],cutover:{mode:projection.mode,version:1,updatedAt:new Date(0).toISOString(),updatedBy:'system'}}
 };
}

export class PostgresOutcomeReadRepository implements OutcomeReadRepository {
 private db:OutcomeQueryConnection;private workspaceScope:string;private kpis:KpiRow[];private now:Date;
 constructor(db:OutcomeQueryConnection,workspaceScope:string,kpis:KpiRow[]=[],now=new Date()){this.db=db;this.workspaceScope=workspaceScope;this.kpis=kpis;this.now=now;}
 async queryOutcomes(scope:ActorScope,query:OutcomePortfolioQuery){
  const teams=[...scope.visibleTeamIds].sort(),admin=scope.workspaceRole==='WORKSPACE_ADMIN';
  const result=await this.db.query(SQL,[this.workspaceScope,teams,scope.memberId,admin]);
  const projection=result.rows[0]?.projection as Projection|undefined;if(!projection)fail('STATE_DATA','Operational outcome projection is unavailable.',503);
  const state=stateFromProjection(projection),actor=state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  const visibleKpis=projection.mode==='ENFORCED'&&!admin?this.kpis.filter(row=>scope.visibleTeamIds.has(row.team_id)):this.kpis;
  return outcomePortfolio(state,actor,visibleKpis,query,this.now,scope);
 }
}
