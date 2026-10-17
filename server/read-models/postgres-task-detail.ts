import type {ActorScope,AccessState} from '../../src/domain/access.ts';
import {HIDDEN_HUMAN_ACTIVITY_ACTIONS} from '../../src/domain/activity-visibility.ts';
import type {State} from '../../src/domain/model.ts';
import {taskDetailView,type TaskDetailPage} from '../../src/domain/task-detail-view.ts';
import {identifier,fail} from '../../src/domain/validation.ts';
import {stateFromTables} from '../pm-tables.ts';
import type {TaskDetailReadRepository} from './types.ts';

export interface TaskDetailQueryConnection {query(text:string,params?:unknown[]):Promise<{rows:Array<{projection?:unknown}>}>;}
type Projection={mode:'COMPATIBILITY'|'ENFORCED';tables:Record<string,Record<string,unknown>[]>;roles:AccessState['workspaceRoles'];memberships:AccessState['teamMemberships'];projectTeams:AccessState['projectTeams'];firstActual:string|null;};

// One SQL statement gives an internally consistent, current-authority view. Only the
// requested Task and its readable one-hop relations enter the transport projection.
const DETAIL_SQL=`/* task-detail:projection */
with cutover as (
 select coalesce((select mode from pm_workspace.pm_access_cutover where scope=$1),'COMPATIBILITY') as mode
), authority as (
 select m.id,m.name,m.role,m.active,m.version,m."createdAt",c.mode,
 coalesce(wr.role,case when c.mode<>'ENFORCED' and m.role='PM' then 'WORKSPACE_ADMIN' else 'USER' end) as workspace_role
 from pm_workspace.pm_members m cross join cutover c
 left join pm_workspace.pm_workspace_roles wr on wr.scope=m.scope and wr.member_id=m.id
 where m.scope=$1 and m.id=$2 and m.active
), own_teams as (
 select tm.* from pm_workspace.pm_team_memberships tm where tm.scope=$1 and tm.member_id=$2 and tm.active
), target as (
 select t.id from pm_workspace.pm_tasks t
 join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream cross join authority a
 where t.scope=$1 and t.id=$3 and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or w."teamId" in(select team_id from own_teams))
), candidate_tasks as (
 select id from target
 union select h."parentId" from pm_workspace.pm_task_hierarchy h where h.scope=$1 and h.id in(select id from target)
 union select h.id from pm_workspace.pm_task_hierarchy h where h.scope=$1 and h."parentId" in(select id from target)
 union select case when l."sourceId"=$3 then l."targetId" else l."sourceId" end
 from pm_workspace.pm_task_links l where l.scope=$1 and l.active and (l."sourceId" in(select id from target) or l."targetId" in(select id from target))
), selected_tasks as (
 select t.id,t.position,t.title,case when t.id=$3 then t.description else '' end as description,t.workstream,t."projectId",t."ownerId",t.priority,
 t."plannedStartDate"::text as "plannedStartDate",t."dueDate"::text as "dueDate",t.status,t."requiresReview",t."workType",t."estimatedHours",t.version,t."createdBy",t."createdAt",t."updatedAt"
 from pm_workspace.pm_tasks t join candidate_tasks c on c.id=t.id
 join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream cross join authority a
 where t.scope=$1 and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or w."teamId" in(select team_id from own_teams))
), selected_projects as (
 select p.id,p.title,p.archived,p.position from pm_workspace.pm_projects p cross join authority a
 where p.scope=$1 and p.id in(select "projectId" from selected_tasks where id=$3)
 and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or exists(select 1 from pm_workspace.pm_project_teams pt join own_teams tm on tm.team_id=pt.team_id where pt.scope=p.scope and pt.project_id=p.id))
), selected_updates as (
 select u.id,u.position,u."taskId",u."authorId",u.kind,u.message,u."createdAt" from pm_workspace.pm_task_updates u
 where u.scope=$1 and u."taskId" in(select id from target)
), selected_activity as (
 select e.id,e.actor_id as "actorId",e.action,e.entity_id as "entityId",e.detail,e.created_at as "createdAt"
 from pm_workspace.activity_events e where e.scope=$1 and e.entity_id in(select id from target) and not(e.action=any($4::text[]))
 order by e.created_at desc,e.id desc limit 20
), selected_schedule as (
 select d.id,d.position,d.document from pm_workspace.pm_schedule_documents d where d.scope=$1 and d.id in(select id from target)
), candidate_members as (
 select id from authority union select "ownerId" from selected_tasks union select "authorId" from selected_updates union select "actorId" from selected_activity
 union select value->>'requestedBy' from selected_schedule s cross join lateral jsonb_array_elements(coalesce(s.document->'dueChanges','[]'::jsonb))
 union select value->>'decidedBy' from selected_schedule s cross join lateral jsonb_array_elements(coalesce(s.document->'dueChanges','[]'::jsonb))
), selected_members as (
 select m.id,m.name,m.role,m.active,m.version,m."createdAt",m.position from pm_workspace.pm_members m cross join authority a
 where m.scope=$1 and m.id in(select * from candidate_members)
 and (a.workspace_role='WORKSPACE_ADMIN' or not exists(select 1 from pm_workspace.pm_registrations r where r.scope=m.scope and r.id=m.id and r.status in('pending','rejected')))
 and (a.mode<>'ENFORCED' or a.workspace_role='WORKSPACE_ADMIN' or m.id=$2 or (
  not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=m.scope and wr.member_id=m.id and wr.role='WORKSPACE_ADMIN')
  and exists(select 1 from pm_workspace.pm_team_memberships tm join own_teams own on own.team_id=tm.team_id where tm.scope=m.scope and tm.member_id=m.id and tm.active)
 ))
)
select jsonb_build_object(
 'mode',(select mode from cutover),
 'tables',jsonb_build_object(
  'members',coalesce((select jsonb_agg(to_jsonb(m) order by m.position,m.id) from selected_members m),'[]'::jsonb),
  'tasks',coalesce((select jsonb_agg(to_jsonb(t) order by t.position,t.id) from selected_tasks t),'[]'::jsonb),
  'projects',coalesce((select jsonb_agg(to_jsonb(p) order by p.position,p.id) from selected_projects p),'[]'::jsonb),
  'workstreams',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'name',w.name,'teamId',w."teamId",'version',w.version,'active',w.active,'position',w.position) order by w.position,w.id)
    from pm_workspace.pm_workstreams w where w.scope=$1 and w.id in(select workstream from selected_tasks)),'[]'::jsonb),
  'task_links',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'sourceId',l."sourceId",'targetId',l."targetId",'active',l.active,'createdAt',l."createdAt") order by l.position,l.id)
    from pm_workspace.pm_task_links l where l.scope=$1 and l.active and (l."sourceId"=$3 or l."targetId"=$3) and l."sourceId" in(select id from selected_tasks) and l."targetId" in(select id from selected_tasks)),'[]'::jsonb),
  'task_hierarchy',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'parentId',h."parentId",'position',h.position) order by h.position,h.id)
    from pm_workspace.pm_task_hierarchy h where h.scope=$1 and h.id in(select id from selected_tasks) and h."parentId" in(select id from selected_tasks)),'[]'::jsonb),
  'task_updates',coalesce((select jsonb_agg(to_jsonb(u) order by u.position,u.id) from selected_updates u),'[]'::jsonb),
  'schedule_documents',coalesce((select jsonb_agg(to_jsonb(s) order by s.position,s.id) from selected_schedule s),'[]'::jsonb),
  'planning_documents',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'document',d.document,'position',d.position)) from pm_workspace.pm_planning_documents d
    where d.scope=$1 and d.id='calendar' and exists(select 1 from target)),'[]'::jsonb),
  'activity',coalesce((select jsonb_agg(to_jsonb(e) order by e."createdAt",e.id) from selected_activity e),'[]'::jsonb)
 ),
 'roles',coalesce((select jsonb_agg(jsonb_build_object('id',wr.id,'memberId',wr.member_id,'role',wr.role)) from pm_workspace.pm_workspace_roles wr where wr.scope=$1 and wr.member_id in(select id from selected_members)),'[]'::jsonb),
 'memberships',coalesce((select jsonb_agg(jsonb_build_object('id',tm.id,'memberId',tm.member_id,'teamId',tm.team_id,'role',tm.role,'active',tm.active))
    from pm_workspace.pm_team_memberships tm where tm.scope=$1 and tm.member_id in(select id from selected_members) and tm.active),'[]'::jsonb),
 'projectTeams',coalesce((select jsonb_agg(jsonb_build_object('id',pt.id,'projectId',pt.project_id,'teamId',pt.team_id)) from pm_workspace.pm_project_teams pt where pt.scope=$1 and pt.project_id in(select id from selected_projects)),'[]'::jsonb),
 'firstActual',(select min(e.work_date)::text from pm_workspace.pm_fte_actual_entries e where e.scope=$1 and e.task_id in(select id from target))
) as projection`;

export class PostgresTaskDetailReadRepository implements TaskDetailReadRepository {
 private db:TaskDetailQueryConnection;private scope:string;private now:Date;
 constructor(db:TaskDetailQueryConnection,scope:string,now=new Date()){this.db=db;this.scope=scope;this.now=now;}
 async queryTaskDetail(actor:ActorScope,taskId:string):Promise<TaskDetailPage>{
  identifier(taskId);
  const result=await this.db.query(DETAIL_SQL,[this.scope,actor.memberId,taskId,HIDDEN_HUMAN_ACTIVITY_ACTIONS]);
  const p=result.rows[0]?.projection as Projection|undefined;if(!p)fail('STATE_DATA','Task detail projection unavailable.',503);
  const state=stateFromTables(p.tables);
  state.access={workspaceRoles:p.roles,teamMemberships:p.memberships,projectTeams:p.projectTeams,cutover:{mode:p.mode,version:1,updatedAt:'',updatedBy:''}};
  state.activity=(p.tables.activity??[]).map(row=>({...row,createdAt:new Date(String(row.createdAt)).toISOString(),requestId:'',requestHash:'',result:{id:'',version:0},changes:{}})) as State['activity'];
  // Schedule derivation needs only the earliest recorded execution date, not any
  // ledger note, contributor identity, clock interval or private row payload.
  if(p.firstActual)state.fte.actualEntries=[{taskId,workDate:p.firstActual} as State['fte']['actualEntries'][number]];
  return taskDetailView(state,actor,taskId,this.now);
 }
}
