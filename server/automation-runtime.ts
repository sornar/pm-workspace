import {randomUUID} from 'node:crypto';
import type {AutomationEffect,AutomationRun,AutomationState} from '../src/domain/automation-model.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {evaluateAutomation,type AutomationMatch} from '../src/domain/automation-evaluator.ts';
import type {State} from '../src/domain/model.ts';
import {actorScope,can,workspaceAdmin} from '../src/domain/access.ts';
import {DomainError} from '../src/domain/validation.ts';
import type {Repository} from './store.ts';
import type {WebhookOutboxDelivery} from './webhook-outbox.ts';
import {holdCutover,reserveInternalWrite,type InternalJobContext} from './write-cutover.ts';

export interface AutomationRuntime {tick(now?:string,context?:InternalJobContext):Promise<AutomationRun>;}

const id=(prefix:string)=>`${prefix}_${randomUUID()}`;
const occurrenceIdentity=(ruleId:string,subjectKey:string,conditionKey:string)=>`${ruleId}\0${subjectKey}\0${conditionKey}`;

function recipients(state:State,ruleTeamId:string|null,match:AutomationMatch,effect:Extract<AutomationEffect,{type:'IN_APP'}>):string[]{
 const result=new Set<string>();
 const visible=(memberId:string)=>{const member=state.members.find(row=>row.id===memberId&&row.active);if(!member)return false;if(ruleTeamId===null)return true;const scope=actorScope(state.access,member);return workspaceAdmin(scope)||scope.visibleTeamIds.has(ruleTeamId);};
 if((effect.audience==='OWNER'||effect.audience==='BOTH')&&match.ownerId&&visible(match.ownerId))result.add(match.ownerId);
 if(effect.audience==='PM'||effect.audience==='BOTH')for(const member of state.members){
  if(!member.active)continue;const scope=actorScope(state.access,member);
  if(ruleTeamId===null?workspaceAdmin(scope):workspaceAdmin(scope)||can(scope,'automation.manage',ruleTeamId))result.add(member.id);
 }
 return [...result].sort();
}

export function createAutomationRuntime(repository:Repository,workspaceId:string,delivery?:WebhookOutboxDelivery):AutomationRuntime{
 return {tick:async(now=new Date().toISOString(),context)=>{
  const cutover=repository.cutover;
  if(cutover&&!context)holdCutover();
  const intent=context?await reserveInternalWrite(cutover,context.secret,'automation','tick',context.requestId):undefined;
  const run=await repository.transact(state=>{
   const next=structuredClone(state),automation:AutomationState=next.automation??emptyAutomationState();next.automation=automation;
   const matches=evaluateAutomation(next,automation.rules,now),live=new Set(matches.map(match=>occurrenceIdentity(match.ruleId,match.subjectKey,match.conditionKey)));
   const openByIdentity=new Map(automation.occurrences.filter(row=>row.resolvedAt===null).map(row=>[occurrenceIdentity(row.ruleId,row.subjectKey,row.conditionKey),row]));
   let occurrencesCreated=0,notificationsCreated=0,outboxCreated=0,resolved=0;
   for(const occurrence of automation.occurrences){
    const key=occurrenceIdentity(occurrence.ruleId,occurrence.subjectKey,occurrence.conditionKey);
    if(occurrence.resolvedAt===null&&!live.has(key)){occurrence.resolvedAt=now;resolved++;}
   }
   for(const match of matches){
    const key=occurrenceIdentity(match.ruleId,match.subjectKey,match.conditionKey),existing=openByIdentity.get(key);
    if(existing){existing.lastMatchedAt=now;continue;}
    const rule=automation.rules.find(row=>row.id===match.ruleId&&row.enabled&&!row.deletedAt);if(!rule)continue;
    const occurrence={id:id('occ'),ruleId:rule.id,ruleVersion:rule.version,subjectKey:match.subjectKey,sourceKey:match.subjectKey,conditionKey:match.conditionKey,matchedAt:now,lastMatchedAt:now,resolvedAt:null,notificationIds:[] as string[],outboxIds:[] as string[]};
    automation.occurrences.push(occurrence);openByIdentity.set(key,occurrence);occurrencesCreated++;
    rule.effects.forEach((effect,effectIndex)=>{
     if(effect.type==='IN_APP')for(const recipientId of recipients(next,rule.teamId??null,match,effect)){
      const notificationId=id('note');automation.notifications.push({id:notificationId,recipientId,ruleId:rule.id,occurrenceId:occurrence.id,subjectKey:match.subjectKey,title:match.title,summary:match.summary,href:match.href,severity:match.severity,createdAt:now,readAt:null,version:1});occurrence.notificationIds.push(notificationId);notificationsCreated++;
     }
     else {
      const endpoint=automation.endpoints.find(row=>row.id===effect.endpointId&&row.active&&!row.deletedAt);if(!endpoint)return;
      const outboxId=id('out'),eventId=id('evt');automation.outbox.push({id:outboxId,endpointId:endpoint.id,occurrenceId:occurrence.id,effectIndex,eventType:'pm.automation.matched',payload:{id:eventId,type:'pm.automation.matched',occurredAt:now,workspaceId,rule:{id:rule.id,name:rule.name},subject:{key:match.subjectKey,href:match.href},summary:match.summary},status:'PENDING',attempts:0,nextAttemptAt:now,leaseToken:null,leaseExpiresAt:null,lastStatus:null,lastErrorCode:null,createdAt:now,deliveredAt:null});occurrence.outboxIds.push(outboxId);outboxCreated++;
     }
    });
   }
   const result:AutomationRun={id:intent&&context?`run_${context.requestId}`:id('run'),startedAt:now,finishedAt:now,rulesEvaluated:automation.rules.filter(rule=>rule.enabled&&!rule.deletedAt).length,subjectsMatched:matches.length,occurrencesCreated,notificationsCreated,outboxCreated,resolved,status:'COMPLETED',errorCode:null};automation.runs.push(result);
   return {state:next,result};
  },intent);
  if(delivery){
   try{
    if(intent)await delivery.deliverDue(now,intent);
    else await delivery.deliverDue(now);
   }catch(error){
    if(!intent||!(error instanceof DomainError)||error.code!=='WRITE_CUTOVER_HELD')throw error;
   }
  }
  return run;
 }};
}
