import {actionCenter,type ActionItem} from './action-center.ts';
import type {State} from './model.ts';
import {bangkokDate} from './selectors.ts';
import {actorScope,taskTeamId,workspaceAdmin} from './access.ts';
import {projectTeamIds} from './project-scope.ts';
import type {AutomationRule} from './automation-model.ts';

export interface AutomationMatch {
 ruleId:string;
 subjectKey:string;
 conditionKey:string;
 title:string;
 summary:string;
 href:string;
 ownerId?:string;
 severity:'REMINDER'|'ESCALATION';
}

const DAY_MS=86_400_000;
const dayNumber=(date:string)=>Date.parse(date+'T00:00:00.000Z')/DAY_MS;
const openTask=(status:string)=>!['DONE','CANCELLED'].includes(status);
function actionInTeam(state:State,action:ActionItem,teamId:string):boolean{
 if(action.taskId){const task=state.tasks.find(row=>row.id===action.taskId);return Boolean(task&&taskTeamId(state,task)===teamId);}
 if(action.projectId&&projectTeamIds(state,action.projectId).includes(teamId))return true;
 return Boolean(action.ownerId&&(state.access?.teamMemberships??[]).some(row=>row.active&&row.memberId===action.ownerId&&row.teamId===teamId));
}

export function evaluateAutomation(state:State,rules:AutomationRule[],now:string):AutomationMatch[]{
 const when=new Date(now),today=bangkokDate(when),todayNumber=dayNumber(today),matches:AutomationMatch[]=[];
 const enabled=[...rules].filter(rule=>rule.enabled&&!rule.deletedAt).sort((a,b)=>a.id.localeCompare(b.id));
 let pmActions:ReturnType<typeof actionCenter>['items']|null=null;
 for(const rule of enabled){
  const teamId=rule.teamId??null;
  if(rule.condition.type==='ACTION_OPEN_FOR'){
   const pm=state.members.find(member=>member.active&&workspaceAdmin(actorScope(state.access,member)))??state.members.find(member=>member.active&&member.role==='PM');
   if(!pm)continue;
   pmActions??=actionCenter(state,pm,now,{limit:Number.MAX_SAFE_INTEGER},actorScope(state.access,pm)).items;
   const thresholdMs=rule.condition.hours*3_600_000;
   for(const action of pmActions){
    if(teamId!==null&&!actionInTeam(state,action,teamId))continue;
    if(!rule.condition.kinds.includes(action.kind)||!action.createdAt)continue;
    const opened=Date.parse(action.createdAt);if(!Number.isFinite(opened)||when.getTime()-opened<thresholdMs)continue;
    matches.push({ruleId:rule.id,subjectKey:'action:'+action.id,conditionKey:`ACTION_OPEN_FOR:${rule.condition.hours}:${action.kind}:${action.createdAt}`,title:action.title,summary:action.summary,href:action.href,...(action.ownerId?{ownerId:action.ownerId}:{}),severity:action.severity==='URGENT'?'ESCALATION':'REMINDER'});
   }
   continue;
  }
  for(const task of state.tasks){
   if(teamId!==null&&taskTeamId(state,task)!==teamId)continue;
   if(!openTask(task.status)||!task.dueDate)continue;
   const due=dayNumber(task.dueDate),delta=due-todayNumber;
   if(rule.condition.type==='TASK_DUE_IN'){
    if(delta<0||delta>rule.condition.days)continue;
    matches.push({ruleId:rule.id,subjectKey:'task:'+task.id,conditionKey:`TASK_DUE_IN:${rule.condition.days}:${task.dueDate}`,title:task.title,summary:`Task is due ${task.dueDate}`,href:'/tasks?task='+encodeURIComponent(task.id),...(task.ownerId?{ownerId:task.ownerId}:{}),severity:'REMINDER'});
   }else{
    const overdueDays=-delta;if(overdueDays<=0||overdueDays<rule.condition.days)continue;
    matches.push({ruleId:rule.id,subjectKey:'task:'+task.id,conditionKey:`TASK_OVERDUE_FOR:${rule.condition.days}:${task.dueDate}`,title:task.title,summary:`Task is overdue since ${task.dueDate}`,href:'/tasks?task='+encodeURIComponent(task.id),...(task.ownerId?{ownerId:task.ownerId}:{}),severity:'ESCALATION'});
   }
  }
 }
 return matches.sort((a,b)=>a.ruleId.localeCompare(b.ruleId)||a.subjectKey.localeCompare(b.subjectKey)||a.conditionKey.localeCompare(b.conditionKey));
}
