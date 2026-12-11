import type {ActorScope} from '../../src/domain/access.ts';
import {addDays,bangkokDate} from '../../src/domain/selectors.ts';
import type {TaskQuery,TaskQueryItem,TaskQueryPage} from '../../src/domain/task-query.ts';
import {fail} from '../../src/domain/validation.ts';
import type {TaskReadRepository} from './types.ts';

export interface TaskQueryConnection {
 query(text:string,params?:unknown[]):Promise<{rows:Record<string,unknown>[]}>;
}

type Built={where:string;params:unknown[]};
const dateValue=(value:unknown):string=>value==null?'':value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10);
const timestampValue=(value:unknown):string=>value instanceof Date?value.toISOString():new Date(String(value)).toISOString();

function filters(scopeName:string,scope:ActorScope,query:TaskQuery,now:Date):Built{
 const params:unknown[]=[scopeName],conditions=['t.scope=$1'];
 const bind=(value:unknown,cast='')=>{params.push(value);return `$${params.length}${cast}`;};
 if(scope.workspaceRole!=='WORKSPACE_ADMIN'){
  const teams=[...scope.visibleTeamIds].sort();
  conditions.push(teams.length?`w."teamId"=any(${bind(teams,'::text[]')})`:'false');
 }
 if(query.mine)conditions.push(`t."ownerId"=${bind(scope.memberId)}`);
 if(query.queue){
  const today=bangkokDate(now),todayParam=()=>bind(today,'::date');
  if(query.queue==='open')conditions.push(`t.status not in ('DONE','CANCELLED')`);
  if(query.queue==='unscheduled')conditions.push(`t.status not in ('DONE','CANCELLED') and t."dueDate" is null`);
  if(query.queue==='overdue')conditions.push(`t.status not in ('DONE','CANCELLED') and t."dueDate"<${todayParam()}`);
  if(query.queue==='upcoming')conditions.push(`t.status not in ('DONE','CANCELLED') and t."dueDate">=${todayParam()} and t."dueDate"<=${bind(addDays(today,7),'::date')}`);
  if(query.queue==='review')conditions.push(`t.status='IN_REVIEW'`);
  if(query.queue==='attention')conditions.push(`((t.status not in ('DONE','CANCELLED') and t."dueDate"<${todayParam()}) or t.status in ('BLOCKED','IN_REVIEW'))`);
 }
 if(query.search)conditions.push(`position(lower(${bind(query.search)}) in lower(concat(t.title,' ',t.description,' ',t.id)))>0`);
 if(query.team)conditions.push(`w."teamId"=${bind(query.team)}`);
 if(query.workstream)conditions.push(`t.workstream=${bind(query.workstream)}`);
 if(query.owner)conditions.push(`t."ownerId"=${bind(query.owner)}`);
 if(query.status)conditions.push(`t.status=${bind(query.status)}`);
 if(query.priority)conditions.push(`t.priority=${bind(query.priority)}`);
 if(query.project)conditions.push(`t."projectId"=${bind(query.project)}`);
 if(query.workType)conditions.push(`t."workType"=${bind(query.workType)}`);
 if(query.from)conditions.push(`t."dueDate">=${bind(query.from,'::date')}`);
 if(query.to)conditions.push(`t."dueDate"<=${bind(query.to,'::date')}`);
 return {where:conditions.join(' and '),params};
}

function taskFromRow(row:Record<string,unknown>):TaskQueryItem{
 return {
  id:String(row.id),title:String(row.title),description:String(row.description??''),workstream:String(row.workstream),projectId:String(row.projectId??''),ownerId:String(row.ownerId),
  priority:row.priority as TaskQueryItem['priority'],plannedStartDate:dateValue(row.plannedStartDate),dueDate:dateValue(row.dueDate),
  status:row.status as TaskQueryItem['status'],requiresReview:Boolean(row.requiresReview),workType:row.workType as TaskQueryItem['workType'],
  estimatedHours:row.estimatedHours==null?null:Number(row.estimatedHours),version:Number(row.version),createdBy:String(row.createdBy),createdAt:timestampValue(row.createdAt),updatedAt:timestampValue(row.updatedAt),
  ...(row.parentTaskId?{parentTaskId:String(row.parentTaskId)}:{}),effort:{actual:Number(row.actualHours??0),plan:Number(row.planHours??0)}
 };
}

export class PostgresTaskReadRepository implements TaskReadRepository {
 private db:TaskQueryConnection;private workspaceScope:string;private now:Date;
 constructor(db:TaskQueryConnection,workspaceScope:string,now=new Date()){this.db=db;this.workspaceScope=workspaceScope;this.now=now;}
 async queryTasks(scope:ActorScope,query:TaskQuery):Promise<TaskQueryPage>{
  const built=filters(this.workspaceScope,scope,query,this.now),cursor=query.cursor??'';
  const cursorParam=`$${built.params.length+1}`;
  const metadata=await this.db.query(`with filtered as (
   select t.id from pm_workspace.pm_tasks t
   join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream
   where ${built.where}
  )
  select count(*)::integer as total,case when ${cursorParam}::text='' then true else count(*) filter(where id=${cursorParam})>0 end as cursor_valid from filtered`,[...built.params,cursor]);
  const total=Number(metadata.rows[0]?.total??0),cursorValid=Boolean(metadata.rows[0]?.cursor_valid);
  if(!cursorValid)fail('VALIDATION','Invalid task cursor.',400);

  const limitParam=`$${built.params.length+2}`;
  const rows=await this.db.query(`with cursor_row as (
   select t."dueDate" as sort_due,t.position
   from pm_workspace.pm_tasks t
   where t.scope=$1 and t.id=${cursorParam}
  ),page as (
   select t.id,t.position,t."dueDate" as sort_due
   from pm_workspace.pm_tasks t
   join pm_workspace.pm_workstreams w on w.scope=t.scope and w.id=t.workstream
   where ${built.where}
    and (${cursorParam}::text='' or (coalesce(t."dueDate",date '9999-12-31'),t.position)>(select coalesce(sort_due,date '9999-12-31'),position from cursor_row))
   order by t."dueDate" asc nulls last,t.position
   limit ${limitParam}
  )
  select t.id,t.title,t.description,t.workstream,t."projectId",t."ownerId",t.priority,t."plannedStartDate"::text as "plannedStartDate",t."dueDate"::text as "dueDate",t.status,t."requiresReview",t."workType",t."estimatedHours",t.version,t."createdBy",t."createdAt",t."updatedAt",h."parentId" as "parentTaskId",page.position,
   coalesce((select sum(p.planned_hours) from pm_workspace.pm_fte_plan_allocations p where p.scope=t.scope and p.task_id=t.id),0)::double precision as "planHours",
   coalesce((select sum(a.actual_hours) from pm_workspace.pm_fte_actual_entries a where a.scope=t.scope and a.task_id=t.id),0)::double precision as "actualHours"
  from page
  join pm_workspace.pm_tasks t on t.scope=$1 and t.id=page.id
  left join pm_workspace.pm_task_hierarchy h on h.scope=t.scope and h.id=t.id
  order by page.sort_due asc nulls last,page.position`,[...built.params,cursor,query.limit+1]);
  const hasMore=rows.rows.length>query.limit,items=rows.rows.slice(0,query.limit).map(taskFromRow);
  return {items,total,nextCursor:hasMore?(items.at(-1)?.id??null):null};
 }
}
