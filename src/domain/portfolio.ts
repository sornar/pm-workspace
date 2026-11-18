import type {ActorScope} from './access.ts';
import {accessEnforced,actorScope as deriveActorScope,canReadProject,projectTeamIds} from './access.ts';
import type {Member,State,Task} from './model.ts';
import type {KpiRow} from '../../server/kpi-store.ts';
import {getWorkstreams} from './workstreams.ts';
import {bangkokDate,isOpen} from './selectors.ts';
import {outcomePortfolio} from './outcome-view.ts';
import {dateOnly,fail,identifier} from './validation.ts';

export interface PortfolioQuery {
 team?:string;workstream?:string;project?:string;kpi?:number;from?:string;to?:string;
}
export interface PortfolioTeamSummary {
 teamId:string;
 outcomes:{kpis:number;linkedProjects:number;linkedTasks:number;openTasks:number;blockedTasks:number;overdueTasks:number};
 projects:{active:number;overdue:number};
 tasks:{open:number;blocked:number;inReview:number;overdue:number};
 fte:{plannedHours:number;actualHours:number};
 automation:{escalations:number};
}
export interface PortfolioPage {items:PortfolioTeamSummary[];}

export function normalizePortfolioQuery(params:URLSearchParams):PortfolioQuery{
 const allowed=['team','workstream','project','kpi','from','to'];
 for(const key of params.keys())if(!allowed.includes(key)||params.getAll(key).length!==1)fail('VALIDATION','Invalid portfolio query parameter.');
 const query:PortfolioQuery={};
 for(const key of ['team','workstream','project'] as const){const value=params.get(key);if(value)query[key]=identifier(value);}
 const kpi=params.get('kpi');if(kpi!==null){if(!/^[1-9]\d*$/.test(kpi)||!Number.isSafeInteger(Number(kpi)))fail('VALIDATION','Invalid KPI identifier.');query.kpi=Number(kpi);}
 for(const key of ['from','to'] as const){const value=params.get(key);if(value)query[key]=dateOnly(value);}
 if(query.from&&query.to&&query.from>query.to)fail('VALIDATION','Portfolio date range is invalid.');
 return query;
}

const inPeriod=(value:string,query:PortfolioQuery)=>{
 if(!query.from&&!query.to)return true;
 if(!value)return false;
 return (!query.from||value>=query.from)&&(!query.to||value<=query.to);
};
const sum=(values:number[])=>values.reduce((total,value)=>total+value,0);
const notificationTaskId=(subjectKey:string):string=>{
 if(subjectKey.startsWith('task:'))return subjectKey.slice(5);
 if(subjectKey.startsWith('action:action:'))return subjectKey.split(':')[3]??'';
 return '';
};

export function portfolioView(state:State,actor:Member,kpis:readonly KpiRow[],query:PortfolioQuery,now=new Date(),actorScope?:ActorScope):PortfolioPage{
 const scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state),workstreams=getWorkstreams(state).filter(row=>row.active!==false);
 const workstreamById=new Map(workstreams.map(row=>[row.id,row])),today=bangkokDate(now);
 const taskTeam=(task:Pick<Task,'workstream'>)=>workstreamById.get(task.workstream)?.teamId??'';
 const visibleTasks=state.tasks.filter(task=>(!enforced||scope.workspaceRole==='WORKSPACE_ADMIN'||Boolean(taskTeam(task)&&scope.visibleTeamIds.has(taskTeam(task))))&&(!query.workstream||task.workstream===query.workstream)&&(!query.project||task.projectId===query.project));
 const visibleTaskById=new Map(visibleTasks.map(task=>[task.id,task])),visibleTaskTeamById=new Map(visibleTasks.map(task=>[task.id,taskTeam(task)]));
 const visibleProjects=state.projects.filter(project=>!project.archived&&(!enforced||canReadProject(state,scope,project))&&(!query.project||project.id===query.project));
 const visibleKpis=kpis.filter(row=>(!enforced||scope.workspaceRole==='WORKSPACE_ADMIN'||scope.visibleTeamIds.has(row.team_id))&&(!query.kpi||row.id===query.kpi)&&(!query.workstream||row.workstream_id===query.workstream));
 const teamIds=new Set<string>();
 for(const row of workstreams)teamIds.add(row.teamId);
 for(const row of visibleKpis)teamIds.add(row.team_id);
 let teams=[...teamIds].filter(teamId=>!enforced||scope.workspaceRole==='WORKSPACE_ADMIN'||scope.visibleTeamIds.has(teamId));
 if(query.team)teams=teams.filter(teamId=>teamId===query.team);
 if(query.workstream){const teamId=workstreamById.get(query.workstream)?.teamId;teams=teams.filter(row=>row===teamId);}
 const occurrences=new Map((state.automation?.occurrences??[]).map(row=>[row.id,row]));
 const items=teams.sort().map(teamId=>{
  const teamTasks=visibleTasks.filter(task=>visibleTaskTeamById.get(task.id)===teamId&&inPeriod(task.dueDate,query));
  const teamProjects=visibleProjects.filter(project=>projectTeamIds(state,project.id).includes(teamId)&&inPeriod(project.dueDate,query));
  const outcome=outcomePortfolio(state,actor,[...visibleKpis],{team:teamId,...(query.workstream?{workstream:query.workstream}:{}),...(query.kpi?{kpi:query.kpi}:{}),...(query.project?{project:query.project}:{}),limit:Number.MAX_SAFE_INTEGER},now,scope);
  const planned=state.fte.planAllocations.filter(row=>row.taskId&&inPeriod(row.weekStart,query)&&visibleTaskById.has(row.taskId)&&visibleTaskTeamById.get(row.taskId)===teamId);
  const actual=state.fte.actualEntries.filter(row=>row.taskId&&inPeriod(row.workDate,query)&&visibleTaskById.has(row.taskId)&&visibleTaskTeamById.get(row.taskId)===teamId);
  const escalations=(state.automation?.notifications??[]).filter(note=>{
   if(note.severity!=='ESCALATION')return false;
   const occurrence=occurrences.get(note.occurrenceId);if(occurrence?.resolvedAt)return false;
   const taskId=notificationTaskId(note.subjectKey);return Boolean(taskId&&visibleTaskById.has(taskId)&&visibleTaskTeamById.get(taskId)===teamId);
  }).length;
  return {
   teamId,
   outcomes:{
    kpis:outcome.items.length,
    linkedProjects:sum(outcome.items.map(row=>row.delivery.linkedProjects)),
    linkedTasks:sum(outcome.items.map(row=>row.delivery.linkedTasks)),
    openTasks:sum(outcome.items.map(row=>row.delivery.openTasks)),
    blockedTasks:sum(outcome.items.map(row=>row.delivery.blockedTasks)),
    overdueTasks:sum(outcome.items.map(row=>row.delivery.overdueTasks))
   },
   projects:{active:teamProjects.length,overdue:teamProjects.filter(project=>Boolean(project.dueDate&&project.dueDate<today)).length},
   tasks:{open:teamTasks.filter(isOpen).length,blocked:teamTasks.filter(task=>task.status==='BLOCKED').length,inReview:teamTasks.filter(task=>task.status==='IN_REVIEW').length,overdue:teamTasks.filter(task=>isOpen(task)&&Boolean(task.dueDate&&task.dueDate<today)).length},
   fte:{plannedHours:sum(planned.map(row=>row.plannedHours)),actualHours:sum(actual.map(row=>row.actualHours))},
   automation:{escalations}
  };
 });
 return {items};
}
