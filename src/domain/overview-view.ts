import {accessEnforced,actorScope,canManageTask,projectTeamIds,workspaceAdmin,type ActorScope} from './access.ts';
import {publicData} from './engine.ts';
import {fteSummary,type FteProjectEffort} from './fte-view.ts';
import {DEFAULT_TEAMS,type Project,type PublicActivity,type PublicMember,type State,type Task,type WorkstreamDefinition} from './model.ts';
import {isOpen,isOverdue,isUpcoming,projectTracking,projectProgress} from './selectors.ts';
import {dateOnly,fail,identifier} from './validation.ts';
import {bangkokWeekStart} from './fte-calculations.ts';

export interface OverviewQuery {weekStart:string;teamId?:string;projectId?:string;}
export interface OverviewMetrics {open:number;overdue:number;upcoming:number;review:number;}
export type OverviewTaskSummary=Pick<Task,'id'|'title'|'status'|'priority'|'dueDate'|'ownerId'|'projectId'|'workstream'|'requiresReview'>;
export interface OverviewProjectFact {
 project:Pick<Project,'id'|'title'|'ownerId'|'startDate'|'dueDate'|'archived'>;
 // Older snapshots without bindings cannot authorize a team-specific handoff.
 reviewTeamIds?:string[];
 tracking:Omit<ReturnType<typeof projectTracking>,'nextTask'>&{nextTask:OverviewTaskSummary|null};
 effort:FteProjectEffort|null;
}
export interface OverviewWorkstreamFact {id:string;name:string;teamId:string;total:number;open:number;done:number;blocked:number;progress:number|null;}
export interface OverviewPage {
 query:OverviewQuery;checkedAt:string;metrics:OverviewMetrics;attention:OverviewTaskSummary[];
 projects:OverviewProjectFact[];workstreams:OverviewWorkstreamFact[];members:Array<Pick<PublicMember,'id'|'name'|'active'>>;
 governance:{openRisks:number;awaitingDecisions:number};recentActivity:PublicActivity[];
 sourceStates:{workspace:'available';fte:'available'|'unavailable'};
}
export interface OverviewSourceInput {fteAvailable?:boolean;}

export function normalizeOverviewQuery(params:URLSearchParams):OverviewQuery {
 const allowed=['weekStart','team','project'];
 for(const key of params.keys())if(!allowed.includes(key)||params.getAll(key).length!==1)fail('VALIDATION','Invalid overview query parameter.',400);
 const weekStart=dateOnly(params.get('weekStart'));
 if(!weekStart||bangkokWeekStart(weekStart)!==weekStart)fail('VALIDATION','weekStart must be a Monday.',400);
 return {weekStart,...(params.get('team')?{teamId:identifier(params.get('team'))}:{}),...(params.get('project')?{projectId:identifier(params.get('project'))}:{})};
}

/** Reference projection only; the future PostgreSQL adapter must query scoped columns. */
export function overviewView(state:State,caller:ActorScope,query:OverviewQuery,now=new Date(),sources:OverviewSourceInput={}):OverviewPage {
 const normalized=normalizeOverviewQuery(new URLSearchParams({weekStart:query.weekStart,...(query.teamId?{team:query.teamId}:{}),...(query.projectId?{project:query.projectId}:{})}));
 const actor=state.members.find(member=>member.id===caller.memberId&&member.active);
 if(!actor)fail('FORBIDDEN','Actor is no longer active.',403);
 // Caller identity selects the actor; role/Team authority comes from current state.
 const scope=actorScope(state.access,actor),admin=workspaceAdmin(scope);
 if(normalized.teamId&&accessEnforced(state)&&!admin&&!scope.visibleTeamIds.has(normalized.teamId))fail('FORBIDDEN','Team unavailable in this scope.',403);
 const data=publicData(state,admin,DEFAULT_TEAMS,scope.memberId);
 if(normalized.projectId&&!data.projects.some(project=>project.id===normalized.projectId))fail('NOT_FOUND','Project unavailable in this scope.',404);
 const memberIds=new Set(data.members.map(member=>member.id));
 const safeOwner=(id:string)=>memberIds.has(id)?id:'';
 const summary=({id,title,status,priority,dueDate,ownerId,projectId,workstream,requiresReview}:Task):OverviewTaskSummary=>({id,title,status,priority,dueDate,ownerId:safeOwner(ownerId),projectId,workstream,requiresReview});
 const selectedWorkstreams=data.workstreams.filter(row=>!normalized.teamId||row.teamId===normalized.teamId);
 const workstreamIds=new Set(selectedWorkstreams.map(row=>row.id));
 const reviewTeams=new Set(selectedWorkstreams.map(row=>row.teamId)
  .filter(id=>!accessEnforced(state)||admin||scope.visibleTeamIds.has(id)));
 const tasks=data.tasks.filter(task=>workstreamIds.has(task.workstream)&&(!normalized.projectId||task.projectId===normalized.projectId));
 const selectedProjects=data.projects.filter(project=>(!project.archived||project.id===normalized.projectId)&&(!normalized.projectId||project.id===normalized.projectId)&&(!normalized.teamId||projectTeamIds(state,project.id).includes(normalized.teamId)));
 const metrics={open:tasks.filter(isOpen).length,overdue:tasks.filter(task=>isOverdue(task,now)).length,upcoming:tasks.filter(task=>isUpcoming(task,now)).length,review:tasks.filter(task=>task.status==='IN_REVIEW').length};
 const attention=tasks.filter(task=>task.ownerId===scope.memberId||canManageTask(state,scope,task)).filter(task=>isOverdue(task,now)||task.status==='BLOCKED'||task.status==='IN_REVIEW').sort((a,b)=>(a.dueDate||'9999').localeCompare(b.dueDate||'9999')||a.id.localeCompare(b.id)).slice(0,6).map(summary);
 const fteAvailable=sources.fteAvailable!==false;
 const effort=new Map(fteAvailable?fteSummary(state,actor,normalized.weekStart,normalized.teamId?{teamId:normalized.teamId}:{},scope).projectEffort.map(row=>[row.projectId,row]):[]);
 const projects:OverviewProjectFact[]=selectedProjects.map(project=>{
  const {nextTask,...facts}=projectTracking(project.id,tasks,now);
  const reviewTeamIds=projectTeamIds(state,project.id).filter(id=>reviewTeams.has(id));
  return {reviewTeamIds,project:{id:project.id,title:project.title,ownerId:safeOwner(project.ownerId),startDate:project.startDate,dueDate:project.dueDate,archived:project.archived},tracking:{...facts,nextTask:nextTask?summary(nextTask):null},effort:effort.get(project.id)??null};
 });
 const workstreams=selectedWorkstreams.map((row:WorkstreamDefinition)=>{const rows=tasks.filter(task=>task.workstream===row.id);return {id:row.id,name:row.name,teamId:row.teamId,total:rows.length,open:rows.filter(isOpen).length,done:rows.filter(task=>task.status==='DONE').length,blocked:rows.filter(task=>task.status==='BLOCKED').length,progress:projectProgress(rows)};});
 const activeProjects=new Set(selectedProjects.filter(project=>!project.archived).map(project=>project.id));
 const selectedGovernance=data.governance.filter(row=>activeProjects.has(row.projectId));
 const activityIds=new Set([...tasks.map(task=>task.id),...selectedProjects.map(project=>project.id),...selectedGovernance.map(row=>row.id),...(!normalized.projectId?selectedWorkstreams.map(row=>row.id):[])]);
 const activity=data.activity.filter(row=>(!normalized.projectId&&!normalized.teamId)||activityIds.has(row.entityId));
 return {
  query:normalized,checkedAt:now.toISOString(),metrics,attention,projects,workstreams,
  members:data.members.map(({id,name,active})=>({id,name,active})),
  governance:{openRisks:selectedGovernance.filter(row=>row.kind==='RISK'&&row.status!=='CLOSED').length,awaitingDecisions:selectedGovernance.filter(row=>row.kind==='DECISION'&&row.outcome==='PROPOSED').length},
  recentActivity:activity.slice(-5).reverse().map(row=>({...row,actorId:safeOwner(row.actorId)})),
  sourceStates:{workspace:'available',fte:fteAvailable?'available':'unavailable'}
 };
}
