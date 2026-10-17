import type {ActorScope,AccessState} from '../../src/domain/access.ts';
import {HIDDEN_HUMAN_ACTIVITY_ACTIONS} from '../../src/domain/activity-visibility.ts';
import {emptyFteState} from '../../src/domain/fte-model.ts';
import type {State} from '../../src/domain/model.ts';
import {overviewView,type OverviewPage,type OverviewQuery} from '../../src/domain/overview-view.ts';
import {fail} from '../../src/domain/validation.ts';
import {stateFromTables} from '../pm-tables.ts';
import type {OverviewReadRepository} from './types.ts';

export interface OverviewQueryConnection {query(text:string,params?:unknown[]):Promise<{rows:Array<{projection?:unknown}>}>;}
type Projection={mode:'COMPATIBILITY'|'ENFORCED';tables:Record<string,Record<string,unknown>[]>;roles:AccessState['workspaceRoles'];memberships:AccessState['teamMemberships'];projectTeams:AccessState['projectTeams'];fte:Pick<State['fte'],'supporters'|'capacityOverrides'|'planAllocations'|'actualEntries'>;activity:State['activity'];};

const SQL_SCOPE=`/* overview:scoped-projection */
with cutover as (
 select coalesce((select mode from pm_workspace.pm_access_cutover where scope=$1),'COMPATIBILITY') as mode
), authority as (
 select m.id,m.role,m.active,c.mode,
  coalesce(wr.role,case when c.mode<>'ENFORCED' and m.role='PM' then 'WORKSPACE_ADMIN' else 'USER' end) as workspace_role
 from pm_workspace.pm_members m cross join cutover c
 left join pm_workspace.pm_workspace_roles wr on wr.scope=m.scope and wr.member_id=m.id
 where m.scope=$1 and m.id=$2 and m.active
), own_teams as (
 select tm.team_id from pm_workspace.pm_team_memberships tm
 where tm.scope=$1 and tm.member_id=$2 and tm.active
), visible_members as (
 select m.id from pm_workspace.pm_members m cross join authority a
 where m.scope=$1
  and not exists(select 1 from pm_workspace.pm_registrations r where r.scope=m.scope and r.id=m.id and r.status in('pending','rejected'))
  and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or m.id=$2 or (
   not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=m.scope and wr.member_id=m.id and wr.role='WORKSPACE_ADMIN')
   and exists(select 1 from pm_workspace.pm_team_memberships tm join own_teams own on own.team_id=tm.team_id
    where tm.scope=m.scope and tm.member_id=m.id and tm.active)
  ))
), visible_workstreams as (
 select w.id from pm_workspace.pm_workstreams w cross join authority a
 where w.scope=$1 and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or w."teamId" in(select team_id from own_teams))
), selected_workstreams as (
 select w.id from pm_workspace.pm_workstreams w
 where w.scope=$1 and w.id in(select id from visible_workstreams) and ($4::text='' or w."teamId"=$4)
), visible_projects as (
 select p.id from pm_workspace.pm_projects p cross join authority a
 where p.scope=$1 and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or exists(
  select 1 from pm_workspace.pm_project_teams pt join own_teams own on own.team_id=pt.team_id
  where pt.scope=p.scope and pt.project_id=p.id
 ))
), selected_projects as (
 select p.id from pm_workspace.pm_projects p
 where p.scope=$1 and p.id in(select id from visible_projects)
  and ($3::text='' or p.id=$3)
  and ($4::text='' or exists(select 1 from pm_workspace.pm_project_teams pt where pt.scope=p.scope and pt.project_id=p.id and pt.team_id=$4))
), selected_tasks as (
 select t.id from pm_workspace.pm_tasks t
 where t.scope=$1 and t.workstream in(select id from selected_workstreams)
  and ($3::text='' or t."projectId" in(select id from selected_projects))
), visible_governance as (
 select g.id from pm_workspace.pm_governance g where g.scope=$1 and g."projectId" in(select id from visible_projects)
), selected_governance as (
 select g.id from pm_workspace.pm_governance g where g.scope=$1 and g."projectId" in(select id from selected_projects)
), activity_entities as (
 select id from selected_tasks
 union select id from selected_projects
 union select id from selected_governance
 union select id from selected_workstreams where $3::text=''
 union select id from visible_members where $3::text='' and $4::text=''
), selected_activity as (
 select e.id,e.actor_id,e.action,e.entity_id,e.detail,e.created_at
 from pm_workspace.activity_events e
 where e.scope=$1 and e.entity_id in(select id from activity_entities) and not(e.action=any($6::text[]))
 order by e.created_at desc,e.id desc limit 5
)
`;
const SQL_DATA=`
select jsonb_build_object(
 'mode',(select mode from cutover),
 'tables',jsonb_build_object(
  'members',coalesce((select jsonb_agg(jsonb_build_object(
    'id',m.id,'name',m.name,'role',m.role,'active',m.active,'version',m.version,
    'createdAt',m."createdAt",'defaultWeeklyCapacityHours',m."defaultWeeklyCapacityHours",'position',m.position
   ) order by m.position,m.id) from pm_workspace.pm_members m where m.scope=$1 and m.id in(select id from visible_members)),'[]'::jsonb),
  'projects',coalesce((select jsonb_agg(jsonb_build_object(
    'id',p.id,'title',p.title,'description','','ownerId',p."ownerId",'startDate',coalesce(p."startDate"::text,''),
    'dueDate',coalesce(p."dueDate"::text,''),'archived',p.archived,'version',p.version,'createdAt',p."createdAt",'updatedAt',p."updatedAt",'position',p.position
   ) order by p.position,p.id) from pm_workspace.pm_projects p where p.scope=$1 and p.id in(select id from selected_projects)),'[]'::jsonb),
  'tasks',coalesce((select jsonb_agg(jsonb_build_object(
    'id',t.id,'title',t.title,'description','','workstream',t.workstream,'projectId',coalesce(t."projectId",''),
    'ownerId',t."ownerId",'priority',t.priority,'plannedStartDate',coalesce(t."plannedStartDate"::text,''),
    'dueDate',coalesce(t."dueDate"::text,''),'status',t.status,'requiresReview',t."requiresReview",'workType',t."workType",
    'estimatedHours',t."estimatedHours",'version',t.version,'createdBy',t."createdBy",'createdAt',t."createdAt",'updatedAt',t."updatedAt",'position',t.position
   ) order by t.position,t.id) from pm_workspace.pm_tasks t where t.scope=$1 and t.id in(select id from selected_tasks)),'[]'::jsonb),
  'workstreams',coalesce((select jsonb_agg(jsonb_build_object(
    'id',w.id,'teamId',w."teamId",'name',w.name,'description','','version',w.version,'active',w.active,'position',w.position
   ) order by w.position,w.id) from pm_workspace.pm_workstreams w where w.scope=$1 and w.id in(select id from selected_workstreams)),'[]'::jsonb),
  'governance',coalesce((select jsonb_agg(jsonb_build_object(
    'id',g.id,'kind',g.kind,'projectId',g."projectId",'title',g.title,'ownerId',g."ownerId",'description','','mitigation','',
    'likelihood',g.likelihood,'impact',g.impact,'dueDate',coalesce(g."dueDate"::text,''),'status',g.status,'version',g.version,
    'createdBy',g."createdBy",'createdAt',g."createdAt",'updatedAt',g."updatedAt",'outcome',g.outcome,'rationale','',
    'decidedBy',coalesce(g."decidedBy",''),'decidedAt',g."decidedAt",'position',g.position
   ) order by g.position,g.id) from pm_workspace.pm_governance g where g.scope=$1 and g.id in(select id from selected_governance)),'[]'::jsonb)
 ),
`;
const SQL_ACCESS_FTE=`
 'roles',coalesce((select jsonb_agg(jsonb_build_object(
   'id',wr.id,'memberId',wr.member_id,'role',wr.role
  ) order by wr.id) from pm_workspace.pm_workspace_roles wr
  where wr.scope=$1 and wr.member_id in(select id from visible_members)),'[]'::jsonb),
 'memberships',coalesce((select jsonb_agg(jsonb_build_object(
   'id',tm.id,'memberId',tm.member_id,'teamId',tm.team_id,'role',tm.role,'active',tm.active
  ) order by tm.team_id,tm.member_id,tm.id) from pm_workspace.pm_team_memberships tm
  where tm.scope=$1 and tm.member_id in(select id from visible_members) and tm.active),'[]'::jsonb),
 'projectTeams',coalesce((select jsonb_agg(jsonb_build_object(
   'id',pt.id,'projectId',pt.project_id,'teamId',pt.team_id
  ) order by pt.project_id,pt.team_id,pt.id) from pm_workspace.pm_project_teams pt
  where pt.scope=$1 and pt.project_id in(select id from selected_projects)),'[]'::jsonb),
 'fte',jsonb_build_object(
  'supporters','[]'::jsonb,
  'capacityOverrides','[]'::jsonb,
  'planAllocations',coalesce((select jsonb_agg(jsonb_build_object(
    'id',p.id,'memberId',p.member_id,'weekStart',p.week_start::text,'workType',p.work_type,'taskId',coalesce(p.task_id,''),
    'plannedHours',p.planned_hours::double precision,'version',p.version,'createdBy','','createdAt','','updatedAt',''
   ) order by p.id) from pm_workspace.pm_fte_plan_allocations p
   where p.scope=$1 and p.task_id in(select id from selected_tasks) and p.week_start=$5::date),'[]'::jsonb),
  'actualEntries',coalesce((select jsonb_agg(jsonb_build_object(
    'id',e.id,'memberId',e.member_id,'workDate',e.work_date::text,'workType',e.work_type,'taskId',coalesce(e.task_id,''),
    'entryMode',e.entry_mode,'startTime','','endTime','','elapsedHours',null,'actualHours',e.actual_hours::double precision,
    'note','','version',e.version,'createdBy','','createdAt','','updatedAt',''
   ) order by e.id) from pm_workspace.pm_fte_actual_entries e
   where e.scope=$1 and e.task_id in(select id from selected_tasks)
    and e.work_date>=$5::date and e.work_date<$5::date+7),'[]'::jsonb)
 ),
 'activity',coalesce((select jsonb_agg(jsonb_build_object(
   'id',e.id,'actorId',e.actor_id,'action',e.action,'entityId',e.entity_id,'detail',e.detail,'createdAt',e.created_at
  ) order by e.created_at,e.id) from selected_activity e),'[]'::jsonb)
) as projection`;
const OVERVIEW_SQL=SQL_SCOPE+SQL_DATA+SQL_ACCESS_FTE;

export class PostgresOverviewReadRepository implements OverviewReadRepository {
 private db:OverviewQueryConnection;private scope:string;private now:Date;
 constructor(db:OverviewQueryConnection,scope:string,now=new Date()){this.db=db;this.scope=scope;this.now=now;}
 async queryOverview(actor:ActorScope,query:OverviewQuery):Promise<OverviewPage>{
  const result=await this.db.query(OVERVIEW_SQL,[this.scope,actor.memberId,query.projectId??'',query.teamId??'',query.weekStart,HIDDEN_HUMAN_ACTIVITY_ACTIONS]);
  const p=result.rows[0]?.projection as Projection|undefined;if(!p)fail('STATE_DATA','Overview projection unavailable.',503);
  const tables={...p.tables,members:(p.tables.members??[]).map(row=>({...row,email:'',googleSub:''}))};
  const state=stateFromTables(tables);
  state.access={workspaceRoles:p.roles??[],teamMemberships:p.memberships??[],projectTeams:p.projectTeams??[],cutover:{mode:p.mode,version:1,updatedAt:'',updatedBy:''}};
  state.fte=emptyFteState();
  state.fte.supporters.push(...(p.fte?.supporters??[]));
  state.fte.capacityOverrides.push(...(p.fte?.capacityOverrides??[]));
  state.fte.planAllocations.push(...(p.fte?.planAllocations??[]));
  state.fte.actualEntries.push(...(p.fte?.actualEntries??[]));
  state.activity=(p.activity??[]).map(row=>({
   id:String(row.id),actorId:String(row.actorId??''),action:String(row.action) as State['activity'][number]['action'],
   entityId:String(row.entityId??''),detail:String(row.detail??''),createdAt:new Date(String(row.createdAt)).toISOString(),
   requestId:'',requestHash:'',result:{id:'',version:0},changes:{}
  }));
  return overviewView(state,actor,query,this.now);
 }
}
