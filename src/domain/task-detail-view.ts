import type {ActorScope} from './access.ts';
import {actorScope,canManageTask,workspaceAdmin} from './access.ts';
import {publicData} from './engine.ts';
import {DEFAULT_TEAMS,type Project,type PublicActivity,type PublicMember,type State,type Task,type TaskUpdate,type WorkstreamDefinition} from './model.ts';
import {identifier,fail} from './validation.ts';
import {taskScheduleView} from './task-schedule.ts';
import {isHumanActivity} from './activity-visibility.ts';
import type {TaskScheduleView} from './task-schedule-model.ts';

export type RelatedTaskSummary=Pick<Task,'id'|'title'|'status'|'dueDate'|'ownerId'|'projectId'|'workstream'>;
export interface TaskDetailPage {
 task:Task;
 parent:RelatedTaskSummary|null;
 children:RelatedTaskSummary[];
 related:RelatedTaskSummary[];
 project:Pick<Project,'id'|'title'|'archived'>|null;
 workstream:Pick<WorkstreamDefinition,'id'|'name'|'teamId'>|null;
 members:Array<Pick<PublicMember,'id'|'name'|'active'>>;
 updates:TaskUpdate[];
 recentActivity:PublicActivity[];
 schedule:TaskScheduleView;
 capabilities:{manage:boolean;edit:boolean;review:boolean};
 checkedAt:string;
}

/** Memory/reference implementation. No production SQL or HTTP route uses this yet. */
export function taskDetailView(state:State,caller:ActorScope,taskId:string,now=new Date()):TaskDetailPage {
 identifier(taskId);
 const actor=state.members.find(row=>row.id===caller.memberId&&row.active);
 if(!actor)fail('FORBIDDEN','Actor is no longer active.',403);
 const scope=actorScope(state.access,actor);
 const data=publicData(state,workspaceAdmin(scope),DEFAULT_TEAMS,scope.memberId);
 const target=data.tasks.find(row=>row.id===taskId);
 if(!target)fail('NOT_FOUND','Task unavailable in this scope.',404);
 const visibleTasks=new Map(data.tasks.map(row=>[row.id,row]));
 const visibleMembers=new Map(data.members.map(row=>[row.id,row]));
 const safeOwner=(id:string)=>visibleMembers.has(id)?id:'';
 const summarize=({id,title,status,dueDate,ownerId,projectId,workstream}:Task):RelatedTaskSummary=>({id,title,status,dueDate,ownerId:safeOwner(ownerId),projectId,workstream});
 const parent=target.parentTaskId?visibleTasks.get(target.parentTaskId):undefined;
 const children=data.tasks.filter(row=>row.parentTaskId===target.id).map(summarize);
 const linked=new Set(data.links.filter(row=>row.active&&(row.sourceId===target.id||row.targetId===target.id)).map(row=>row.sourceId===target.id?row.targetId:row.sourceId));
 const related=data.tasks.filter(row=>linked.has(row.id)&&row.id!==target.id).map(summarize);
 const {parentTaskId:ignored,...record}=target;void ignored;
 // Hidden parent identities must not survive inside the root Task record.
 const task:Task={...record,...(parent?{parentTaskId:parent.id}:{})};
 const updates=data.updates.filter(row=>row.taskId===taskId).map(row=>({...row,authorId:safeOwner(row.authorId)}));
 const recentActivity=state.activity.filter(row=>row.entityId===taskId&&isHumanActivity(row.action))
  .sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id)).slice(-20)
  .map(({id,actorId,action,entityId,detail,createdAt})=>({id,actorId:safeOwner(actorId),action,entityId,detail,createdAt}));
 const schedule=taskScheduleView(state,taskId);
 const referenced=new Set([scope.memberId,target.ownerId,...children.map(row=>row.ownerId),...related.map(row=>row.ownerId),...(parent?[parent.ownerId]:[]),...updates.map(row=>row.authorId),...recentActivity.map(row=>row.actorId),...schedule.dueChanges.flatMap(row=>[row.requestedBy,row.decidedBy])]);
 const members=data.members.filter(row=>referenced.has(row.id)).map(({id,name,active})=>({id,name,active}));
 const project=data.projects.find(row=>row.id===target.projectId),workstream=data.workstreams.find(row=>row.id===target.workstream),manage=canManageTask(state,scope,target);
 return {
  task,parent:parent?summarize(parent):null,children,related,
  project:project?{id:project.id,title:project.title,archived:project.archived}:null,
  workstream:workstream?{id:workstream.id,name:workstream.name,teamId:workstream.teamId}:null,
  members,updates,recentActivity,schedule,
  capabilities:{manage,edit:manage||target.ownerId===actor.id,review:canManageTask(state,scope,target,'task.review')},
  checkedAt:now.toISOString()
 };
}
