import type {Member,Project,State,Task} from './model.ts';
import type {OutcomeLink,OutcomeTargetKind} from './outcomes.ts';
import type {KpiRow} from '../../server/kpi-store.ts';
import {fail,identifier} from './validation.ts';
import {isOpen,isOverdue} from './selectors.ts';
import {actorScope as deriveActorScope,accessEnforced,can,canReadProject,canReadTask,type ActorScope} from './access.ts';

export interface OutcomeKpiSummary {
 id:number;name:string;teamId:string;workstreamId:string|null;
 target:number;actual:number;unit:string;ratingGrade:number;
}
export interface OutcomeTargetSummary {
 kind:OutcomeTargetKind;id:string;title:string;status:string;ownerId:string;
 projectId?:string;dueDate?:string;blocked?:boolean;overdue?:boolean;
}
export interface OutcomePortfolioItem {
 kpiId:number;
 kpi:OutcomeKpiSummary|null;
 availability:'AVAILABLE'|'UNAVAILABLE';
 links:Array<{link:OutcomeLink;target:OutcomeTargetSummary|null}>;
 delivery:{linkedProjects:number;linkedTasks:number;openTasks:number;blockedTasks:number;overdueTasks:number};
}
export interface OutcomePortfolioPage {items:OutcomePortfolioItem[];total:number;nextCursor:string|null;}
export interface OutcomePortfolioQuery {
 team?:string;workstream?:string;kpi?:number;project?:string;task?:string;
 search?:string;attention?:'blocked'|'overdue';limit:number;cursor?:string;
}
export function outcomeCursorId(cursor:string):number {
 const match=/^kpi:([1-9]\d*)$/.exec(cursor),value=match?Number(match[1]):NaN;
 if(!Number.isSafeInteger(value)||value<1)fail('VALIDATION','Invalid outcome cursor.');
 return value;
}
export function normalizeOutcomeQuery(params:URLSearchParams):OutcomePortfolioQuery {
 const allowed=['team','workstream','kpi','project','task','search','attention','limit','cursor'];
 for(const key of params.keys())if(!allowed.includes(key)||params.getAll(key).length!==1)fail('VALIDATION','Invalid outcome query parameter.');
 const limit=Number(params.get('limit')??30);
 if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail('VALIDATION','Invalid outcome page size.');
 const query:OutcomePortfolioQuery={limit};
 for(const key of ['team','workstream','project','task'] as const){const value=params.get(key);if(value)query[key]=identifier(value);}
 const kpi=params.get('kpi');
 if(kpi){if(!/^[1-9]\d*$/.test(kpi)||!Number.isSafeInteger(Number(kpi)))fail('VALIDATION','Invalid KPI identifier.');query.kpi=Number(kpi);}
 const search=(params.get('search')??'').trim();if(search.length>200)fail('VALIDATION','Outcome search is too long.');if(search)query.search=search;
 const attention=params.get('attention');if(attention){if(attention!=='blocked'&&attention!=='overdue')fail('VALIDATION','Invalid delivery attention filter.');query.attention=attention;}
 const cursor=params.get('cursor');if(cursor){outcomeCursorId(cursor);query.cursor=cursor;}
 return query;
}

export function summarizeOutcomeKpi(row:KpiRow):OutcomeKpiSummary {
 const target=Number(row.target),actual=Number(row.actual),ratingGrade=Number(row.rating_grade);
 if(typeof row.name!=='string'||typeof row.unit!=='string'||!Number.isFinite(target)||!Number.isFinite(actual)||!Number.isInteger(ratingGrade)||ratingGrade<1||ratingGrade>5)fail('KPI_DATA','KPI data is not valid for outcome reporting.',503);
 return {id:row.id,name:row.name,teamId:row.team_id,workstreamId:row.workstream_id,target,actual,unit:row.unit,ratingGrade};
}
function taskSummary(task:Task,now:Date):OutcomeTargetSummary {
 return {kind:'task',id:task.id,title:task.title,status:task.status,ownerId:task.ownerId,projectId:task.projectId||undefined,dueDate:task.dueDate||undefined,blocked:task.status==='BLOCKED',overdue:isOverdue(task,now)};
}
function projectSummary(project:Project):OutcomeTargetSummary {
 return {kind:'project',id:project.id,title:project.title,status:project.archived?'ARCHIVED':'ACTIVE',ownerId:project.ownerId,dueDate:project.dueDate||undefined};
}

/** Read-only composition. Delivery counts are not a KPI score or attribution model. */
export function outcomePortfolio(state:State,actor:Member,kpis:KpiRow[],query:OutcomePortfolioQuery,now=new Date(),actorScope?:ActorScope):OutcomePortfolioPage {
 if(!actor.active||!state.members.some(member=>member.id===actor.id&&member.active))fail('FORBIDDEN','An active workspace account is required.',403);
 const scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state);
 const tasks=new Map(state.tasks.map(task=>[task.id,task])),projects=new Map(state.projects.map(project=>[project.id,project]));
 const kpiMap=new Map(kpis.map(row=>[row.id,row]));
 const groups=new Map<number,OutcomeLink[]>();
 for(const link of state.outcomeLinks??[]){const group=groups.get(link.kpiId)??[];group.push(link);groups.set(link.kpiId,group);}
 const ids=[...new Set([...kpiMap.keys(),...groups.keys()])].sort((a,b)=>a-b);
 const items:OutcomePortfolioItem[]=[];
 for(const id of ids){
  if(query.kpi&&id!==query.kpi)continue;
  const row=kpiMap.get(id);
  if(enforced&&(!row||!can(scope,'portfolio.read',row.team_id)))continue;
  if(query.team&&row?.team_id!==query.team||query.workstream&&row?.workstream_id!==query.workstream)continue;
  const links=(groups.get(id)??[]).filter(link=>{
   if(!enforced)return true;
   if(link.targetKind==='task'){const target=tasks.get(link.targetId);return Boolean(target&&canReadTask(state,scope,target));}
   const target=projects.get(link.targetId);return Boolean(target&&canReadProject(state,scope,target));
  }).map(link=>({link:structuredClone(link),target:link.targetKind==='task'?(tasks.has(link.targetId)?taskSummary(tasks.get(link.targetId)!,now):null):(projects.has(link.targetId)?projectSummary(projects.get(link.targetId)!):null)}));
  if(query.project&&!links.some(({target})=>target?.kind==='project'&&target.id===query.project||target?.kind==='task'&&target.projectId===query.project))continue;
  if(query.task&&!links.some(({target})=>target?.kind==='task'&&target.id===query.task||target?.kind==='project'&&tasks.get(query.task!)?.projectId===target.id))continue;
  const text=[row?.name??'',String(id),...links.map(({target})=>target?.title??'')].join(' ').toLocaleLowerCase();
  if(query.search&&!text.includes(query.search.toLocaleLowerCase()))continue;
  const projectIds=new Set(links.filter(({target})=>target?.kind==='project').map(({target})=>target!.id));
  const covered=new Map<string,Task>();
  for(const {target} of links)if(target?.kind==='task')covered.set(target.id,tasks.get(target.id)!);
  for(const task of state.tasks)if(projectIds.has(task.projectId)&&(!enforced||canReadTask(state,scope,task)))covered.set(task.id,task);
  const coveredTasks=[...covered.values()];
  const delivery={linkedProjects:projectIds.size,linkedTasks:covered.size,openTasks:coveredTasks.filter(isOpen).length,blockedTasks:coveredTasks.filter(task=>task.status==='BLOCKED').length,overdueTasks:coveredTasks.filter(task=>isOverdue(task,now)).length};
  if(query.attention==='blocked'&&!delivery.blockedTasks||query.attention==='overdue'&&!delivery.overdueTasks)continue;
  items.push({kpiId:id,kpi:row?summarizeOutcomeKpi(row):null,availability:row?'AVAILABLE':'UNAVAILABLE',links,delivery});
 }
 const after=query.cursor?outcomeCursorId(query.cursor):0;
 const remaining=items.filter(row=>row.kpiId>after),page=remaining.slice(0,query.limit);
 return {items:page,total:items.length,nextCursor:remaining.length>query.limit&&page.length?'kpi:'+page.at(-1)!.kpiId:null};
}
