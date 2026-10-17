import type {ActorScope,AccessState} from '../../src/domain/access.ts';
import type {CurrentRecord,Member,Project,State,Task} from '../../src/domain/model.ts';
import type {OutcomeLink} from '../../src/domain/outcomes.ts';
import {emptyFteState,type FteState} from '../../src/domain/fte-model.ts';
import {emptyAutomationState,type AutomationState} from '../../src/domain/automation-model.ts';
import {portfolioView,type PortfolioQuery} from '../../src/domain/portfolio.ts';
import {fail} from '../../src/domain/validation.ts';
import type {KpiRow} from '../kpi-store.ts';
import type {PortfolioReadRepository} from './types.ts';

export interface PortfolioQueryConnection {query(text:string,params?:unknown[]):Promise<{rows:Array<{projection?:unknown}>}>;}

type Projection={
 mode:'COMPATIBILITY'|'ENFORCED';members:Member[];projects:Project[];tasks:Task[];
 workstreams:Record<string,unknown>[];outcomeLinks:OutcomeLink[];projectTeams:AccessState['projectTeams'];
 fte:Partial<FteState>;automation:Partial<AutomationState>;
};

const SQL=`with cutover as (
 select coalesce((select mode from pm_workspace.pm_access_cutover where scope=$1),'COMPATIBILITY') as mode
), visible_tasks as (
 select t.id from pm_workspace.pm_tasks t join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream cross join cutover c
 where t.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or w."teamId"=any($2::text[]))
), visible_projects as (
 select p.id from pm_workspace.pm_projects p cross join cutover c
 where p.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or exists(
  select 1 from pm_workspace.pm_project_teams pt where pt.scope=p.scope and pt.project_id=p.id and pt.team_id=any($2::text[])
 ))
), visible_notifications as (
 select n.* from pm_workspace.pm_notifications n cross join cutover c
 where n.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or
  (n.subject_key like 'task:%' and substring(n.subject_key from 6) in(select id from visible_tasks)) or
  (n.subject_key like 'action:action:%' and split_part(n.subject_key,':',4) in(select id from visible_tasks)))
)
select jsonb_build_object(
 'mode',(select mode from cutover),
 'members',coalesce((select jsonb_agg(to_jsonb(m)-'scope'-'position' order by m.position) from pm_workspace.pm_members m where m.scope=$1 and m.id=$3),'[]'::jsonb),
 'projects',coalesce((select jsonb_agg(jsonb_build_object(
   'id',p.id,'title',p.title,'ownerId',p."ownerId",'dueDate',coalesce(p."dueDate"::text,''),'archived',p.archived) order by p.position)
   from pm_workspace.pm_projects p where p.scope=$1 and p.id in(select id from visible_projects)),'[]'::jsonb),
 'tasks',coalesce((select jsonb_agg(jsonb_build_object(
   'id',t.id,'title',t.title,'workstream',t.workstream,'projectId',coalesce(t."projectId",''),'ownerId',t."ownerId",
   'dueDate',coalesce(t."dueDate"::text,''),'status',t.status) order by t.position)
   from pm_workspace.pm_tasks t where t.scope=$1 and t.id in(select id from visible_tasks)),'[]'::jsonb),
 'workstreams',coalesce((select jsonb_agg(to_jsonb(w)-'scope'-'position' order by w.position)
   from pm_workspace.pm_workstreams w cross join cutover c where w.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or w."teamId"=any($2::text[]))),'[]'::jsonb),
 'outcomeLinks',coalesce((select jsonb_agg(to_jsonb(l)-'scope'-'position' order by l.position)
   from pm_workspace.pm_outcome_links l cross join cutover c where l.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean
    or (l."targetKind"='task' and l."targetId" in(select id from visible_tasks))
    or (l."targetKind"='project' and l."targetId" in(select id from visible_projects)))),'[]'::jsonb),
 'projectTeams',coalesce((select jsonb_agg(jsonb_build_object('id',pt.id,'projectId',pt.project_id,'teamId',pt.team_id,'version',pt.version,'createdAt',pt.created_at) order by pt.id)
   from pm_workspace.pm_project_teams pt cross join cutover c where pt.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or pt.team_id=any($2::text[]))),'[]'::jsonb),
 'fte',jsonb_build_object(
  'planAllocations',coalesce((select jsonb_agg(jsonb_build_object(
    'id',r.id,'memberId',r.member_id,'weekStart',r.week_start,'workType',r.work_type,'taskId',coalesce(r.task_id,''),'plannedHours',r.planned_hours,
    'version',r.version,'createdBy',r.created_by,'createdAt',r.created_at,'updatedAt',r.updated_at) order by r.week_start,r.id)
    from pm_workspace.pm_fte_plan_allocations r where r.scope=$1 and r.task_id is not null and r.task_id in(select id from visible_tasks)),'[]'::jsonb),
  'actualEntries',coalesce((select jsonb_agg(jsonb_build_object(
    'id',r.id,'memberId',r.member_id,'workDate',r.work_date,'workType',r.work_type,'taskId',coalesce(r.task_id,''),'entryMode',r.entry_mode,
    'startTime',coalesce(r.start_time::text,''),'endTime',coalesce(r.end_time::text,''),'elapsedHours',r.elapsed_hours,'actualHours',r.actual_hours,'note',r.note,
    'version',r.version,'createdBy',r.created_by,'createdAt',r.created_at,'updatedAt',r.updated_at) order by r.work_date,r.id)
    from pm_workspace.pm_fte_actual_entries r where r.scope=$1 and r.task_id is not null and r.task_id in(select id from visible_tasks)),'[]'::jsonb)
 ),
 'automation',jsonb_build_object(
  'notifications',coalesce((select jsonb_agg(jsonb_build_object(
    'id',n.id,'recipientId',n.recipient_id,'ruleId',n.rule_id,'occurrenceId',n.occurrence_id,'subjectKey',n.subject_key,'title',n.title,'summary',n.summary,
    'href',n.href,'severity',n.severity,'createdAt',n.created_at,'readAt',n.read_at,'version',n.version) order by n.created_at,n.id) from visible_notifications n),'[]'::jsonb),
  'occurrences',coalesce((select jsonb_agg(jsonb_build_object(
    'id',o.id,'ruleId',o.rule_id,'ruleVersion',o.rule_version,'subjectKey',o.subject_key,'sourceKey',o.source_key,'conditionKey',o.condition_key,
    'matchedAt',o.matched_at,'lastMatchedAt',o.last_matched_at,'resolvedAt',o.resolved_at,'notificationIds',o.notification_ids,'outboxIds',o.outbox_ids) order by o.id)
    from pm_workspace.pm_automation_occurrences o where o.scope=$1 and exists(select 1 from visible_notifications n where n.occurrence_id=o.id)),'[]'::jsonb)
 )
) as projection`;

function stateFromProjection(projection:Projection):State{
 const current:CurrentRecord[]=[];
 for(const row of projection.workstreams??[]){const id=String(row.id);current.push({id:'workstream:'+id,kind:'workstream',entityId:id,body:row});}
 const fte=emptyFteState();for(const key of ['planAllocations','actualEntries'] as const)(fte[key] as unknown[]).push(...((projection.fte?.[key]??[]) as unknown[]));
 const automation=emptyAutomationState();for(const key of ['occurrences','notifications'] as const)(automation[key] as unknown[]).push(...((projection.automation?.[key]??[]) as unknown[]));
 return {
  members:projection.members??[],projects:projection.projects??[],tasks:projection.tasks??[],links:[],updates:[],activity:[],current,fte,automation,outcomeLinks:projection.outcomeLinks??[],
  access:{workspaceRoles:[],teamMemberships:[],projectTeams:projection.projectTeams??[],cutover:{mode:projection.mode,version:1,updatedAt:new Date(0).toISOString(),updatedBy:'system'}}
 };
}

export class PostgresPortfolioReadRepository implements PortfolioReadRepository {
 private db:PortfolioQueryConnection;private workspaceScope:string;private kpis:readonly KpiRow[];private now:Date;
 constructor(db:PortfolioQueryConnection,workspaceScope:string,kpis:readonly KpiRow[]=[],now=new Date()){this.db=db;this.workspaceScope=workspaceScope;this.kpis=kpis;this.now=now;}
 async queryPortfolio(scope:ActorScope,query:PortfolioQuery){
  const teams=[...scope.visibleTeamIds].sort(),admin=scope.workspaceRole==='WORKSPACE_ADMIN';
  const result=await this.db.query(SQL,[this.workspaceScope,teams,scope.memberId,admin]);
  const projection=result.rows[0]?.projection as Projection|undefined;if(!projection)fail('STATE_DATA','Operational portfolio projection is unavailable.',503);
  const state=stateFromProjection(projection),actor=state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  const visibleKpis=projection.mode==='ENFORCED'&&!admin?this.kpis.filter(row=>scope.visibleTeamIds.has(row.team_id)):this.kpis;
  return portfolioView(state,actor,visibleKpis,query,this.now,scope);
 }
}
