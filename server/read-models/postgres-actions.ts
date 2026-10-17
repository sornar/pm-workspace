import type {ActorScope,AccessState} from '../../src/domain/access.ts';
import type {CurrentRecord,Member,State,Task} from '../../src/domain/model.ts';
import {emptyFteState,type FteState} from '../../src/domain/fte-model.ts';
import {actionCenter} from '../../src/domain/action-center.ts';
import {bangkokDate} from '../../src/domain/selectors.ts';
import {fail} from '../../src/domain/validation.ts';
import type {ActionReadQuery,ActionReadRepository} from './types.ts';

export interface ActionQueryConnection {
 query(text:string,params?:unknown[]):Promise<{rows:Array<{projection?:unknown}>}>;
}

type Projection={
 mode:'COMPATIBILITY'|'ENFORCED';
 members:Member[];tasks:Task[];workstreams:Record<string,unknown>[];
 schedules:Array<{id:string;document:Record<string,unknown>}>;
 governance:Record<string,unknown>[];registrations:Array<{id:string;status:string}>;
 memberships:AccessState['teamMemberships'];projectTeams:AccessState['projectTeams'];
 fte:Partial<FteState>;
};

const SQL=`with cutover as (
 select coalesce((select mode from pm_workspace.pm_access_cutover where scope=$1),'COMPATIBILITY') as mode
), visible_members as (
 select m.id from pm_workspace.pm_members m cross join cutover c
 where m.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or m.id=$3 or (
  not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=m.scope and wr.member_id=m.id and wr.role='WORKSPACE_ADMIN')
  and exists(select 1 from pm_workspace.pm_team_memberships tm where tm.scope=m.scope and tm.member_id=m.id and tm.active and tm.team_id=any($2::text[]))
 ))
), visible_tasks as (
 select t.scope,t.id,t.position,t.title,t.workstream,t."projectId",t."ownerId",t."dueDate",t.status,t."updatedAt"
 from pm_workspace.pm_tasks t join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream cross join cutover c
 where t.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or w."teamId"=any($2::text[]))
), action_tasks as (
 select t.* from visible_tasks t
 where t.status in ('IN_REVIEW','BLOCKED')
  or (t.status not in ('DONE','CANCELLED') and t."dueDate"<$5::date)
  or exists(select 1 from pm_workspace.pm_schedule_documents d where d.scope=t.scope and d.id=t.id)
  or exists(select 1 from pm_workspace.pm_fte_plan_requests r where r.scope=t.scope and r.task_id=t.id and r.status='REQUESTED')
  or exists(select 1 from pm_workspace.pm_fte_owner_reviews r where r.scope=t.scope and r.task_id=t.id and r.status in ('PENDING','RETURNED'))
)
select jsonb_build_object(
 'mode',(select mode from cutover),
 'members',coalesce((select jsonb_agg(to_jsonb(m)-'scope'-'position' order by m.position) from pm_workspace.pm_members m where m.scope=$1 and m.id in(select id from visible_members)),'[]'::jsonb),
 'tasks',coalesce((select jsonb_agg(jsonb_build_object(
   'id',t.id,'title',t.title,'workstream',t.workstream,'projectId',coalesce(t."projectId",''),'ownerId',t."ownerId",
   'dueDate',coalesce(t."dueDate"::text,''),'status',t.status,'updatedAt',t."updatedAt") order by t.position)
   from action_tasks t),'[]'::jsonb),
 'workstreams',coalesce((select jsonb_agg(to_jsonb(w)-'scope'-'position' order by w.position)
   from pm_workspace.pm_workstreams w cross join cutover c where w.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or w."teamId"=any($2::text[]))),'[]'::jsonb),
 'schedules',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'document',d.document) order by d.position)
   from pm_workspace.pm_schedule_documents d where d.scope=$1 and d.id in(select id from action_tasks)),'[]'::jsonb),
 'governance',coalesce((select jsonb_agg(to_jsonb(g)-'scope'-'position' order by g.position)
   from pm_workspace.pm_governance g cross join cutover c where g.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or exists(
    select 1 from pm_workspace.pm_project_teams pt where pt.scope=g.scope and pt.project_id=g."projectId" and pt.team_id=any($2::text[])
   ))),'[]'::jsonb),
 'registrations',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'status',r.status) order by r.position)
   from pm_workspace.pm_registrations r where r.scope=$1 and r.id in(select id from visible_members)),'[]'::jsonb),
 'memberships',coalesce((select jsonb_agg(jsonb_build_object('id',tm.id,'memberId',tm.member_id,'teamId',tm.team_id,'role',tm.role,'active',tm.active,'version',tm.version,'createdAt',tm.created_at,'updatedAt',tm.updated_at,'source',tm.source) order by tm.id)
   from pm_workspace.pm_team_memberships tm cross join cutover c where tm.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or tm.member_id=$3 or tm.team_id=any($2::text[]))
    and (c.mode<>'ENFORCED' or $4::boolean or tm.member_id=$3 or not exists(select 1 from pm_workspace.pm_workspace_roles wr where wr.scope=tm.scope and wr.member_id=tm.member_id and wr.role='WORKSPACE_ADMIN'))),'[]'::jsonb),
 'projectTeams',coalesce((select jsonb_agg(jsonb_build_object('id',pt.id,'projectId',pt.project_id,'teamId',pt.team_id,'version',pt.version,'createdAt',pt.created_at) order by pt.id)
   from pm_workspace.pm_project_teams pt cross join cutover c where pt.scope=$1 and (c.mode<>'ENFORCED' or $4::boolean or pt.team_id=any($2::text[]))),'[]'::jsonb),
 'fte',jsonb_build_object(
  'capacityRequests',coalesce((select jsonb_agg(jsonb_build_object(
    'id',r.id,'memberId',r.member_id,'weekStart',r.week_start,'currentCapacityHours',r.current_capacity_hours,'requestedCapacityHours',r.requested_capacity_hours,
    'reasonCategory',r.reason_category,'reasonDetail',r.reason_detail,'status',r.status,'requestedBy',r.requested_by,'requestedAt',r.requested_at,
    'decidedBy',coalesce(r.decided_by,''),'decidedAt',coalesce(r.decided_at::text,''),'decisionNote',r.decision_note,'version',r.version) order by r.requested_at,r.id)
    from pm_workspace.pm_fte_capacity_requests r where r.scope=$1 and r.status='REQUESTED' and r.member_id in(select id from visible_members)),'[]'::jsonb),
  'planRequests',coalesce((select jsonb_agg(jsonb_build_object(
    'id',r.id,'allocationId',r.allocation_id,'memberId',r.member_id,'taskId',coalesce(r.task_id,''),'weekStart',r.week_start,'currentHours',r.current_hours,'requestedHours',r.requested_hours,
    'reason',r.reason,'status',r.status,'requestedBy',r.requested_by,'requestedAt',r.requested_at,'decidedBy',coalesce(r.decided_by,''),'decidedAt',coalesce(r.decided_at::text,''),'decisionNote',r.decision_note,'version',r.version) order by r.requested_at,r.id)
    from pm_workspace.pm_fte_plan_requests r cross join cutover c where r.scope=$1 and r.status='REQUESTED' and (c.mode<>'ENFORCED' or $4::boolean or r.task_id in(select id from visible_tasks) or r.member_id=$3)),'[]'::jsonb),
  'ownerReviews',coalesce((select jsonb_agg(jsonb_build_object(
    'id',r.id,'memberId',r.member_id,'weekStart',r.week_start,'taskId',r.task_id,'ownerId',r.owner_id,'status',r.status,
    'reviewedSubmissionVersion',r.reviewed_submission_version,'reviewedActualHash',r.reviewed_actual_hash,'comment',r.comment,'decidedAt',coalesce(r.decided_at::text,''),'version',r.version) order by r.week_start,r.id)
    from pm_workspace.pm_fte_owner_reviews r cross join cutover c where r.scope=$1 and r.status in ('PENDING','RETURNED') and (c.mode<>'ENFORCED' or $4::boolean or r.task_id in(select id from visible_tasks) or r.owner_id=$3)),'[]'::jsonb),
  'weekSheets',coalesce((select jsonb_agg(jsonb_build_object(
    'memberId',r.member_id,'weekStart',r.week_start,'status',r.status,'version',r.version,'submittedAt',coalesce(r.submitted_at::text,''),'closedAt',coalesce(r.closed_at::text,''),'closedBy',coalesce(r.closed_by,'')) order by r.week_start,r.member_id)
    from pm_workspace.pm_fte_week_sheets r where r.scope=$1 and r.status='READY_FOR_PM' and $4::boolean and r.member_id in(select id from visible_members)),'[]'::jsonb)
 )
) as projection`;

function stateFromProjection(projection:Projection):State{
 const current:CurrentRecord[]=[];
 for(const row of projection.workstreams??[]){const id=String(row.id);current.push({id:'workstream:'+id,kind:'workstream',entityId:id,body:row});}
 for(const row of projection.schedules??[]){current.push({id:'schedule:'+row.id,kind:'schedule',entityId:row.id,body:{id:row.id,document:row.document}});}
 for(const row of projection.governance??[]){const id=String(row.id);current.push({id:'governance:'+id,kind:'governance',entityId:id,body:row});}
 for(const row of projection.registrations??[]){current.push({id:'registration:'+row.id,kind:'registration',entityId:row.id,body:{status:row.status}});}
 const fte=emptyFteState();
 for(const key of ['capacityRequests','planRequests','ownerReviews','weekSheets'] as const)(fte[key] as unknown[]).push(...((projection.fte?.[key]??[]) as unknown[]));
 return {
  members:projection.members??[],projects:[],tasks:projection.tasks??[],links:[],updates:[],activity:[],current,fte,
  access:{workspaceRoles:[],teamMemberships:projection.memberships??[],projectTeams:projection.projectTeams??[],cutover:{mode:projection.mode,version:1,updatedAt:new Date(0).toISOString(),updatedBy:'system'}}
 };
}

export class PostgresActionReadRepository implements ActionReadRepository {
 private db:ActionQueryConnection;private workspaceScope:string;private now:Date;
 constructor(db:ActionQueryConnection,workspaceScope:string,now=new Date()){this.db=db;this.workspaceScope=workspaceScope;this.now=now;}
 async queryActions(scope:ActorScope,query:ActionReadQuery){
  const teams=[...scope.visibleTeamIds].sort(),admin=scope.workspaceRole==='WORKSPACE_ADMIN';
  const result=await this.db.query(SQL,[this.workspaceScope,teams,scope.memberId,admin,bangkokDate(this.now)]);
  const projection=result.rows[0]?.projection as Projection|undefined;if(!projection)fail('STATE_DATA','Operational action projection is unavailable.',503);
  const state=stateFromProjection(projection),actor=state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  return actionCenter(state,actor,this.now.toISOString(),query,scope);
 }
}
