import {actorScope,canReadMember,canReadProject,canReadTask} from '../src/domain/access.ts';
import {activeActor} from '../src/domain/engine.ts';
import {validateProjectTaskTeam} from '../src/domain/project-scope.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {getCalendar,shiftCalendarDate} from '../src/domain/work-calendar.ts';
import {previewBauOccurrences,parseBauRule,parseBauDueRule} from '../src/domain/bau-recurrence.ts';
import {dateOnly,fail,identifier,record,text} from '../src/domain/validation.ts';
import type {State,Priority} from '../src/domain/model.ts';
import type {BauScheduleDefinition,BauTaskTemplate} from '../src/domain/bau-model.ts';

export function bauReferencesVisible(state:State,actorId:string,definition:Pick<BauScheduleDefinition,'teamId'|'ownerId'|'task'>,task:BauTaskTemplate=definition.task):boolean {
 const scope=actorScope(state.access,activeActor(state,actorId));
 return canReadMember(state,scope,definition.ownerId)&&canReadMember(state,scope,task.ownerId)
  &&canReadTask(state,scope,task)&&(!task.projectId||canReadProject(state,scope,task.projectId));
}

/** Validate the same current references for creation, edits, Preview and new occurrence commits. */
export function validateBauSchedule(state:State,input:unknown,actorId?:string):BauScheduleDefinition {
 const row=record(input),expected=['id','teamId','ownerId','task','rule','dueRule'];
 if(Object.keys(row).some(x=>!expected.includes(x)))fail('VALIDATION','Unknown BAU schedule field.');
 const teamId=identifier(row.teamId),task=record(row.task),fields=['title','description','workstream','projectId','ownerId','priority','estimatedHours','requiresReview'];
 if(Object.keys(task).some(x=>!fields.includes(x)))fail('VALIDATION','Unknown BAU task field.');
 const definition:BauScheduleDefinition={
  id:identifier(row.id),teamId,ownerId:identifier(row.ownerId),
  task:{title:text(task.title,'Task title',180),description:text(task.description,'Description',4000,true),
    workstream:identifier(task.workstream),projectId:task.projectId===''?'':identifier(task.projectId),
    ownerId:identifier(task.ownerId),priority:task.priority as Priority,
    estimatedHours:Number(task.estimatedHours),requiresReview:task.requiresReview as boolean},
  rule:parseBauRule(row.rule),
  dueRule:parseBauDueRule(row.dueRule),
 };
 if(!['LOW','NORMAL','HIGH','URGENT'].includes(definition.task.priority)||
   typeof task.estimatedHours!=='number'||!Number.isFinite(definition.task.estimatedHours)||
   definition.task.estimatedHours<=0||definition.task.estimatedHours>100000||
   typeof task.requiresReview!=='boolean')fail('VALIDATION','Invalid BAU task fields.');
 if(actorId){
  const scope=actorScope(state.access,activeActor(state,actorId));
  if(state.access?.cutover?.mode==='ENFORCED'&&scope.workspaceRole!=='WORKSPACE_ADMIN'&&!scope.visibleTeamIds.has(teamId))
   fail('FORBIDDEN','BAU schedule is outside the current Team scope.',403);
  if(!bauReferencesVisible(state,actorId,definition))fail('FORBIDDEN','A BAU reference is outside the current scope.',403);
 }
 const stream=getWorkstreams(state).find(x=>x.id===definition.task.workstream&&x.active!==false);
 if(!stream||stream.teamId!==teamId)fail('VALIDATION','BAU workstream must be active and in the selected Team.');
 for(const id of [definition.ownerId,definition.task.ownerId]){
  const owner=state.members.find(x=>x.id===id&&x.active);
  if(!owner)fail('VALIDATION','BAU owner must be active.');
  const scope=actorScope(state.access,owner);
  if(state.access?.cutover?.mode==='ENFORCED'&&scope.workspaceRole!=='WORKSPACE_ADMIN'&&!scope.visibleTeamIds.has(teamId))
   fail('FORBIDDEN','BAU owner must belong to the selected Team.',403);
 }
 if(definition.task.projectId){
  const project=state.projects.find(x=>x.id===definition.task.projectId&&!x.archived);
  if(!project)fail('VALIDATION','BAU project is archived or missing.');
  validateProjectTaskTeam(state,project.id,definition.task.workstream);
 }
 const anchor=dateOnly(definition.rule.anchor);
 if(!anchor)fail('VALIDATION','BAU recurrence anchor required.');
 previewBauOccurrences({rule:definition.rule,window:{start:anchor,endExclusive:shiftCalendarDate(anchor,1)},
   dueRule:definition.dueRule,calendar:getCalendar(state),asOfDate:anchor});
 return definition;
}
