import type {AutomationNotification} from './automation-model.ts';
import type {Member,State} from './model.ts';
import {getGovernance} from './governance.ts';
import {accessEnforced,actorScope as deriveActorScope,canReadMember,canReadProject,canReadTask,workspaceAdmin,type ActorScope} from './access.ts';
import {fail} from './validation.ts';

export interface NotificationPage {items:AutomationNotification[];nextCursor:string|null;unreadCount:number;}

function currentEntityVisible(state:State,actor:Member,note:AutomationNotification,scope:ActorScope):boolean{
 if(note.recipientId!==actor.id)return false;
 const enforced=accessEnforced(state),admin=workspaceAdmin(scope),taskVisible=(id:string)=>{const task=state.tasks.find(row=>row.id===id);return Boolean(task&&(!enforced||canReadTask(state,scope,task)));};
 if(note.subjectKey.startsWith('task:'))return taskVisible(note.subjectKey.slice(5));
 if(!note.subjectKey.startsWith('action:action:'))return false;
 const parts=note.subjectKey.split(':'),kind=parts[2],entity=parts[3]??'';
 if(['TASK_OVERDUE','TASK_BLOCKED','TASK_REVIEW','TASK_REWORK','DUE_CHANGE_REVIEW','FTE_PLAN_REQUEST','FTE_OWNER_REVIEW'].includes(kind))return taskVisible(entity);
 if(kind==='FTE_CAPACITY_REQUEST')return state.fte.capacityRequests.some(row=>row.memberId===entity&&row.id===parts[4]&&(!enforced||canReadMember(state,scope,row.memberId)));
 if(kind==='FTE_WEEK_CLOSE')return (!enforced?actor.role==='PM':admin)&&state.members.some(member=>member.id===entity&&member.active);
 if(kind==='GOVERNANCE_DECISION'){const row=getGovernance(state).find(item=>item.id===entity);return Boolean(row&&(!enforced||canReadProject(state,scope,row.projectId)));}
 if(kind==='SIGNUP_REVIEW')return (!enforced?actor.role==='PM':admin)&&state.members.some(member=>member.id===entity);
 return false;
}

export function notificationPage(state:State,actor:Member,query:{unread?:boolean;limit:number;cursor?:string},actorScope?:ActorScope):NotificationPage{
 const scope=actorScope??deriveActorScope(state.access,actor);
 const visible=(state.automation?.notifications??[]).filter(note=>currentEntityVisible(state,actor,note,scope)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
 const unreadCount=visible.filter(note=>note.readAt===null).length;
 const filtered=query.unread===undefined?visible:visible.filter(note=>query.unread?note.readAt===null:note.readAt!==null);
 let start=0;if(query.cursor){const index=filtered.findIndex(note=>note.id===query.cursor);if(index<0)fail('VALIDATION','Invalid notification cursor.',400);start=index+1;}
 const items=filtered.slice(start,start+query.limit),nextCursor=start+items.length<filtered.length&&items.length?items.at(-1)!.id:null;
 return {items:structuredClone(items),nextCursor,unreadCount};
}
