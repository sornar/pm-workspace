import {randomUUID} from 'node:crypto';
import type {Command,CommandResult,Member,State} from './model.ts';
import {fail} from './validation.ts';
import {actorScope as deriveActorScope,canManageProject,canManageTask,canWriteVisibleTask,type ActorScope} from './access.ts';

export type OutcomeTargetKind='project'|'task';
export interface OutcomeLink {
 id:string;
 kpiId:number;
 targetKind:OutcomeTargetKind;
 targetId:string;
 version:number;
 createdBy:string;
 createdAt:string;
 updatedAt:string;
}
export type OutcomeCommand=
 | {type:'LINK_OUTCOME';kpiId:number;targetKind:OutcomeTargetKind;targetId:string}
 | {type:'UNLINK_OUTCOME';id:string;version:number};
export interface OutcomeCommandContext {validatedKpiIds?:ReadonlySet<number>;actorScope?:ActorScope;}
export const isOutcomeCommand=(command:Command):command is OutcomeCommand=>command.type==='LINK_OUTCOME'||command.type==='UNLINK_OUTCOME';

/** Only explicit persisted links; legacy absence denotes no relationships. */
export const outcomeLinks=(state:Pick<State,'outcomeLinks'>):readonly OutcomeLink[]=>state.outcomeLinks??[];

function authorizeTarget(state:State,actor:Member,scope:ActorScope,kind:OutcomeTargetKind,id:string,creating:boolean):void {
 if(!actor.active)fail('FORBIDDEN','An active account is required.',403);
 if(kind==='project'){
  const project=state.projects.find(row=>row.id===id);
  if(creating&&!project)fail('NOT_FOUND','Project not found.',404);
  if(project&&!canManageProject(state,scope,project))fail('FORBIDDEN','You cannot manage outcome links for this project.',403);
  if(creating&&project?.archived)fail('VALIDATION','Archived projects cannot receive new outcome links.');
 }else{
  const task=state.tasks.find(row=>row.id===id);
  if(creating&&!task)fail('NOT_FOUND','Task not found.',404);
  if(!task||!canWriteVisibleTask(state,scope,task)||task.ownerId!==actor.id&&!canManageTask(state,scope,task,'task.manage'))fail('FORBIDDEN','You cannot manage outcome links for this task.',403);
 }
}

export function applyOutcomeCommand(
 state:State,
 actor:Member,
 command:OutcomeCommand,
 now:string,
 context:OutcomeCommandContext={}
):{result:CommandResult;detail:string;changes:Record<string,unknown>}{
 const scope=context.actorScope??deriveActorScope(state.access,actor);
 if(command.type==='LINK_OUTCOME'){
  authorizeTarget(state,actor,scope,command.targetKind,command.targetId,true);
  if(!context.validatedKpiIds?.has(command.kpiId))fail('KPI_UNAVAILABLE','The selected KPI is unavailable. Reload and select an accessible KPI.',409);
  if(outcomeLinks(state).some(row=>row.kpiId===command.kpiId&&row.targetKind===command.targetKind&&row.targetId===command.targetId))fail('DUPLICATE','This outcome relationship already exists.',409);
  const link:OutcomeLink={id:'out_'+randomUUID(),kpiId:command.kpiId,targetKind:command.targetKind,targetId:command.targetId,version:1,createdBy:actor.id,createdAt:now,updatedAt:now};
  state.outcomeLinks=[...outcomeLinks(state),link];
  return {result:{id:link.id,version:1},detail:`Linked KPI ${link.kpiId} to ${link.targetKind} ${link.targetId}`,changes:{outcomeLink:structuredClone(link)}};
 }
 const link=outcomeLinks(state).find(row=>row.id===command.id);
 if(!link)fail('NOT_FOUND','Outcome relationship not found.',404);
 authorizeTarget(state,actor,scope,link.targetKind,link.targetId,false);
 if(link.version!==command.version)fail('CONFLICT','This relationship changed. Reload before removing it.',409);
 state.outcomeLinks=outcomeLinks(state).filter(row=>row.id!==link.id);
 return {result:{id:link.id,version:link.version+1},detail:`Unlinked KPI ${link.kpiId} from ${link.targetKind} ${link.targetId}`,changes:{outcomeLink:structuredClone(link),removed:true}};
}

export function validateOutcomeLinks(state:State):void {
 if(state.outcomeLinks===undefined)return;
 const invalid=():never=>fail('STATE_DATA','Invalid persisted state: outcome relationships',503);
 if(!Array.isArray(state.outcomeLinks))invalid();
 const ids=new Set<string>(),pairs=new Set<string>(),members=new Set(state.members.map(member=>member.id));
 const identifier=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
 const time=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value));
 for(const row of state.outcomeLinks){
  if(!row||typeof row!=='object'||Array.isArray(row))invalid();
  if(Object.keys(row).some(key=>!['id','kpiId','targetKind','targetId','version','createdBy','createdAt','updatedAt'].includes(key)))invalid();
  if(!identifier(row.id)||ids.has(row.id)||!identifier(row.targetId)||!['task','project'].includes(row.targetKind)||!Number.isSafeInteger(row.kpiId)||row.kpiId<1||!Number.isSafeInteger(row.version)||row.version<1||!members.has(row.createdBy)||!time(row.createdAt)||!time(row.updatedAt)||Date.parse(row.updatedAt)<Date.parse(row.createdAt))invalid();
  const pair=JSON.stringify([row.kpiId,row.targetKind,row.targetId]);
  if(pairs.has(pair))invalid();
  ids.add(row.id);pairs.add(pair);
 }
}
