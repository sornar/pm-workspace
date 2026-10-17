import type {ActorScope,AccessState} from '../../src/domain/access.ts';
import {actorScope as freshScope} from '../../src/domain/access.ts';
import type {CurrentRecord,Member,Project,State,Task} from '../../src/domain/model.ts';
import {emptyFteState,type FteState} from '../../src/domain/fte-model.ts';
import {normalizeProjectReviewQuery,projectReview,type ProjectReviewPage,type ProjectReviewQuery} from '../../src/domain/project-review.ts';
import {fail} from '../../src/domain/validation.ts';
import type {ProjectReviewReadRepository,ProjectReviewSourceReaders} from './types.ts';

export interface ProjectReviewQueryConnection {
 query(text:string,params?:unknown[]):Promise<{rows:Array<{projection?:unknown}>}>;
 /** Transaction owners must recover optional-source SQL failures before continuing. */
 optionalQuery?(text:string,params?:unknown[]):Promise<{rows:Array<{projection?:unknown}>}>;
}
type Projection={
 mode:'COMPATIBILITY'|'ENFORCED';members:Member[];projects:Project[];tasks:Task[];
 workstreams:Record<string,unknown>[];schedules:Array<{id:string;document:Record<string,unknown>}>;
 governance:Record<string,unknown>[];plans:Record<string,unknown>[];
 workspaceRoles:AccessState['workspaceRoles'];memberships:AccessState['teamMemberships'];projectTeams:AccessState['projectTeams'];
 outcomeLinks:NonNullable<State['outcomeLinks']>;
};
type FteProjection={fte:Pick<FteState,'planAllocations'|'actualEntries'|'planRequests'|'ownerReviews'>;members:Member[];memberships:AccessState['teamMemberships'];};

// Authority is loaded here, rather than trusting a possibly stale caller's role/Team claims.
// Only this project enters the projection; narrative, auth and audit columns never leave SQL.
const PM_SQL=`/* project-review:pm */
with cutover as (
 select coalesce((select mode from pm_workspace.pm_access_cutover where scope=$1),'COMPATIBILITY') as mode
), authority as (
 select c.mode,m.id,coalesce(wr.role,case when c.mode<>'ENFORCED' and m.role='PM' then 'WORKSPACE_ADMIN' else 'USER' end) as workspace_role
 from cutover c join pm_workspace.pm_members m on m.scope=$1 and m.id=$2 and m.active
 left join pm_workspace.pm_workspace_roles wr on wr.scope=m.scope and wr.member_id=m.id
), own_memberships as (
 select tm.* from pm_workspace.pm_team_memberships tm where tm.scope=$1 and tm.member_id=$2 and tm.active
), selected_project as (
 select p.* from pm_workspace.pm_projects p cross join authority a
 where p.scope=$1 and p.id=$3 and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or exists(
  select 1 from pm_workspace.pm_project_teams pt join own_memberships tm on tm.team_id=pt.team_id where pt.scope=p.scope and pt.project_id=p.id
 ))
), selected_tasks as (
 select t.* from pm_workspace.pm_tasks t join selected_project p on p.scope=t.scope and p.id=t."projectId"
 join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream cross join authority a
 where t.scope=$1 and t."projectId"=$3 and ($4::text='' or w."teamId"=$4) and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or w."teamId" in(select team_id from own_memberships))
), selected_governance as (
 select g.* from pm_workspace.pm_governance g join selected_project p on p.scope=g.scope and p.id=g."projectId"
 where (g.kind='RISK' and g.status<>'CLOSED') or (g.kind='DECISION' and g.outcome='PROPOSED')
), selected_plans as (
 select d.id,d.position,d.document from pm_workspace.pm_planning_documents d cross join authority a
 where d.scope=$1 and d.document->>'kind'='plan' and d.document->>'status'='SUBMITTED'
 and d.document->>'projectId' in(select id from selected_project)
 and ($4::text='' or d.document->>'teamId'=$4)
 and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or d.document->>'teamId' in(select team_id from own_memberships))
 and (a.workspace_role='WORKSPACE_ADMIN' or d.document->>'createdBy'=$2 or (a.mode='ENFORCED' and exists(
  select 1 from own_memberships tm where tm.team_id=d.document->>'teamId' and tm.role='TEAM_PM'
 )))
), selected_schedules as (
 select d.id,d.position,jsonb_build_object('kind','task_schedule','taskId',d.id,
  'dueChanges',coalesce((select jsonb_agg(jsonb_build_object('id',r->>'id','status',r->>'status','requestedBy',r->>'requestedBy','requestedAt',r->>'requestedAt') order by n)
   from jsonb_array_elements(coalesce(d.document->'dueChanges','[]'::jsonb)) with ordinality as x(r,n) where r->>'status'='REQUESTED'),'[]'::jsonb),
  'deliveries',case when jsonb_array_length(coalesce(d.document->'deliveries','[]'::jsonb))=0 then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
   'id',d.document->'deliveries'->-1->>'id','status',d.document->'deliveries'->-1->>'status',
   'returnedAt',d.document->'deliveries'->-1->>'returnedAt','submittedAt',d.document->'deliveries'->-1->>'submittedAt')) end
 ) as document from pm_workspace.pm_schedule_documents d where d.scope=$1 and d.id in(select id from selected_tasks)
), candidate_members as (
 select id from authority union select "ownerId" from selected_project union select "ownerId" from selected_tasks
 union select "ownerId" from selected_governance union select document->>'ownerId' from selected_plans union select document->>'createdBy' from selected_plans
 union select r->>'requestedBy' from selected_schedules d cross join lateral jsonb_array_elements(d.document->'dueChanges') r
), visible_members as (
 select m.* from pm_workspace.pm_members m cross join authority a where m.scope=$1 and m.id in(select * from candidate_members) and (
  a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or m.id=$2 or (
   not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=m.scope and wr.member_id=m.id and wr.role='WORKSPACE_ADMIN')
   and exists(select 1 from pm_workspace.pm_team_memberships tm where tm.scope=m.scope and tm.member_id=m.id and tm.active and tm.team_id in(select team_id from own_memberships))
  ))
)
select jsonb_build_object(
 'mode',(select mode from cutover),
 'members',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'role',m.role,'active',m.active,'createdAt',m."createdAt") order by m.position) from visible_members m),'[]'::jsonb),
 'projects',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'title',p.title,'ownerId',p."ownerId",'archived',p.archived)) from selected_project p),'[]'::jsonb),
 'tasks',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'title',t.title,'workstream',t.workstream,'projectId',t."projectId",'ownerId',t."ownerId",'status',t.status,'dueDate',coalesce(t."dueDate"::text,''),'updatedAt',t."updatedAt") order by t.position) from selected_tasks t),'[]'::jsonb),
 'workstreams',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'teamId',w."teamId",'name',w.name,'active',w.active) order by w.position) from pm_workspace.pm_workstreams w where w.scope=$1 and w.id in(select workstream from selected_tasks)),'[]'::jsonb),
 'schedules',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'document',d.document) order by d.position) from selected_schedules d),'[]'::jsonb),
 'governance',coalesce((select jsonb_agg(jsonb_build_object('id',g.id,'kind',g.kind,'projectId',g."projectId",'title',g.title,'ownerId',g."ownerId",'dueDate',coalesce(g."dueDate"::text,''),'status',g.status,'outcome',g.outcome,'createdAt',g."createdAt",'updatedAt',g."updatedAt") order by g.position) from selected_governance g),'[]'::jsonb),
 'plans',coalesce((select jsonb_agg(jsonb_build_object('kind',d.document->>'kind','id',d.id,'projectId',d.document->>'projectId','teamId',d.document->>'teamId','title',d.document->>'title','status',d.document->>'status','ownerId',d.document->>'ownerId','createdBy',d.document->>'createdBy','dueDate',d.document->>'dueDate','updatedAt',d.document->>'updatedAt') order by d.position) from selected_plans d),'[]'::jsonb),
 'workspaceRoles',coalesce((select jsonb_agg(jsonb_build_object('id',wr.id,'memberId',wr.member_id,'role',wr.role)) from pm_workspace.pm_workspace_roles wr where wr.scope=$1 and wr.member_id in(select id from visible_members)),'[]'::jsonb),
 'memberships',coalesce((select jsonb_agg(jsonb_build_object('id',tm.id,'memberId',tm.member_id,'teamId',tm.team_id,'role',tm.role,'active',tm.active) order by tm.id) from pm_workspace.pm_team_memberships tm where tm.scope=$1 and tm.active and tm.member_id in(select id from visible_members)),'[]'::jsonb),
 'projectTeams',coalesce((select jsonb_agg(jsonb_build_object('id',pt.id,'projectId',pt.project_id,'teamId',pt.team_id) order by pt.id) from pm_workspace.pm_project_teams pt where pt.scope=$1 and pt.project_id in(select id from selected_project)),'[]'::jsonb),
 'outcomeLinks',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'kpiId',l."kpiId",'targetKind',l."targetKind",'targetId',l."targetId") order by l.position) from pm_workspace.pm_outcome_links l where l.scope=$1 and (
  (l."targetKind"='project' and l."targetId" in(select id from selected_project)) or (l."targetKind"='task' and l."targetId" in(select id from selected_tasks)))),'[]'::jsonb)
) as projection`;

// IDs come only from the permitted PM projection. Monday/date casts preserve date-only semantics.
const FTE_SQL=`/* project-review:fte */
with requests as (
 select r.id,r.member_id,r.task_id,r.week_start,r.status,r.requested_by,r.requested_at
 from pm_workspace.pm_fte_plan_requests r where r.scope=$1 and r.task_id=any($2::text[]) and r.week_start=$3::date and r.status='REQUESTED'
), reviews as (
 select r.id,r.member_id,r.task_id,r.week_start,r.owner_id,r.status,r.decided_at
 from pm_workspace.pm_fte_owner_reviews r where r.scope=$1 and r.task_id=any($2::text[]) and r.week_start=$3::date and r.status in ('PENDING','RETURNED')
), participants as (
 select requested_by as id from requests union select owner_id from reviews
), visible_members as (
 select m.id,m.name,m.role,m.active,m."createdAt",m.position from pm_workspace.pm_members m where m.scope=$1 and m.id in(select id from participants) and (
  not $6::boolean or $7::boolean or m.id=$5 or (
   not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=m.scope and wr.member_id=m.id and wr.role='WORKSPACE_ADMIN')
   and exists(select 1 from pm_workspace.pm_team_memberships tm where tm.scope=m.scope and tm.member_id=m.id and tm.active and tm.team_id=any($4::text[]))
  ))
)
select jsonb_build_object(
 'fte',jsonb_build_object(
  'planAllocations',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'taskId',p.task_id,'weekStart',p.week_start::text,'plannedHours',p.planned_hours) order by p.id) from pm_workspace.pm_fte_plan_allocations p where p.scope=$1 and p.task_id=any($2::text[]) and p.week_start=$3::date),'[]'::jsonb),
  'actualEntries',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'taskId',e.task_id,'workDate',e.work_date::text,'actualHours',e.actual_hours) order by e.id) from pm_workspace.pm_fte_actual_entries e where e.scope=$1 and e.task_id=any($2::text[]) and e.work_date>=$3::date and e.work_date<$3::date+7),'[]'::jsonb),
  'planRequests',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'memberId',r.member_id,'taskId',r.task_id,'weekStart',r.week_start::text,'status',r.status,'requestedBy',r.requested_by,'requestedAt',r.requested_at) order by r.id) from requests r),'[]'::jsonb),
  'ownerReviews',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'memberId',r.member_id,'taskId',r.task_id,'weekStart',r.week_start::text,'ownerId',r.owner_id,'status',r.status,'decidedAt',coalesce(r.decided_at::text,'')) order by r.id) from reviews r),'[]'::jsonb)
 ),
 'members',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'role',m.role,'active',m.active,'createdAt',m."createdAt") order by m.position) from visible_members m),'[]'::jsonb),
 'memberships',coalesce((select jsonb_agg(jsonb_build_object('id',tm.id,'memberId',tm.member_id,'teamId',tm.team_id,'role',tm.role,'active',tm.active) order by tm.id) from pm_workspace.pm_team_memberships tm where tm.scope=$1 and tm.active and tm.member_id in(select id from visible_members)),'[]'::jsonb)
) as projection`;

function timestamps<T extends object>(row:T,keys:readonly string[]):T{
 const values=row as Record<string,unknown>;
 for(const key of keys)if(values[key])values[key]=new Date(String(values[key])).toISOString();
 return row;
}
function stateFromProjection(p:Projection):State{
 const current:CurrentRecord[]=[];
 for(const [kind,rows] of [['workstream',p.workstreams],['governance',p.governance]] as const)for(const row of rows){
  const id=String(row.id);current.push({id:kind+':'+id,kind,entityId:id,body:timestamps(row,['createdAt','updatedAt'])});
 }
 for(const row of p.schedules)current.push({id:'schedule:'+row.id,kind:'schedule',entityId:row.id,body:{id:row.id,document:row.document}});
 for(const row of p.plans){const id=String(row.id);current.push({id:'planning:'+id,kind:'planning',entityId:id,body:{id,document:timestamps(row,['updatedAt'])}});}
 return {members:p.members.map(row=>timestamps(row,['createdAt'])),projects:p.projects,tasks:p.tasks.map(row=>timestamps(row,['updatedAt'])),links:[],updates:[],activity:[],current,fte:emptyFteState(),outcomeLinks:p.outcomeLinks,
  access:{workspaceRoles:p.workspaceRoles,teamMemberships:p.memberships,projectTeams:p.projectTeams,cutover:{mode:p.mode,version:1,updatedAt:new Date(0).toISOString(),updatedBy:'system'}}};
}
function mergeFte(state:State,p:FteProjection){
 state.fte={...emptyFteState(),...p.fte};
 for(const row of state.fte.planRequests)timestamps(row,['requestedAt']);
 for(const row of state.fte.ownerReviews)timestamps(row,['decidedAt']);
 for(const row of p.members)if(!state.members.some(member=>member.id===row.id))state.members.push(timestamps(row,['createdAt']));
 for(const row of p.memberships)if(!state.access!.teamMemberships.some(member=>member.id===row.id))state.access!.teamMemberships.push(row);
}

export class PostgresProjectReviewReadRepository implements ProjectReviewReadRepository {
 private db:ProjectReviewQueryConnection;private workspaceScope:string;private now:Date;private readers:ProjectReviewSourceReaders;
 constructor(db:ProjectReviewQueryConnection,workspaceScope:string,now=new Date(),readers:ProjectReviewSourceReaders={}){this.db=db;this.workspaceScope=workspaceScope;this.now=now;this.readers=readers;}
 async queryProjectReview(scope:ActorScope,query:ProjectReviewQuery):Promise<ProjectReviewPage>{
  const normalized=normalizeProjectReviewQuery(new URLSearchParams({project:query.projectId,weekStart:query.weekStart,...(query.teamId?{team:query.teamId}:{})}));
  const result=await this.db.query(PM_SQL,[this.workspaceScope,scope.memberId,normalized.projectId,normalized.teamId??'']);
  const projection=result.rows[0]?.projection as Projection|undefined;if(!projection)fail('STATE_DATA','Project review projection is unavailable.',503);
  const state=stateFromProjection(projection),actor=state.members.find(member=>member.id===scope.memberId&&member.active);
  if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  const current=freshScope(state.access,actor);
  // Validate project AND requested Team before reading either optional source.
  projectReview(state,current,normalized,this.now,{fteAvailable:false});
  let fteAvailable=this.readers.fteAvailable!==false;
  if(fteAvailable)try{
   const result=await (this.db.optionalQuery?.bind(this.db)??this.db.query.bind(this.db))(FTE_SQL,[this.workspaceScope,state.tasks.map(task=>task.id),normalized.weekStart,[...current.visibleTeamIds],current.memberId,projection.mode==='ENFORCED',current.workspaceRole==='WORKSPACE_ADMIN']);
   const data=result.rows[0]?.projection as FteProjection|undefined;if(!data)throw new Error('FTE projection unavailable');mergeFte(state,data);
  }catch{fteAvailable=false;}
  let kpis;
  if(this.readers.kpis)try{
   const ids=[...new Set(state.outcomeLinks!.map(link=>link.kpiId))];kpis=ids.length?await this.readers.kpis(ids):[];
  }catch{/* Optional errors never expose messages or invent recorded zero. */}
  return projectReview(state,current,normalized,this.now,{fteAvailable,kpis,kpiCheckedAt:new Date().toISOString()});
 }
}
